import asyncio
import time
from typing import AsyncIterator, Callable, Dict, List, Optional, TypeVar

from pydantic import BaseModel, Field
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder
from langchain_core.output_parsers import JsonOutputParser, StrOutputParser
from langchain_core.language_models.chat_models import BaseChatModel
from app.core import config
from app.core.observability import LLMCall, timed
from app.llm.openrouter import ModelError, chat_model, model_error, report, require_key, run_within

T = TypeVar("T")

# Models to leave alone until a time: rate limited, hanging, or gone.
_cooldowns: dict[str, float] = {}
RATE_LIMIT_COOLDOWN_SECONDS = 60.0  # when the response doesn't say
MISSING_MODEL_COOLDOWN_SECONDS = 300.0
# After a call that ran out its whole limit, so the rest of the same turn doesn't wait again.
TIMEOUT_COOLDOWN_SECONDS = 30.0


def _models(first: Optional[str] = None) -> List[str]:
    """The models to try, in order: the main one, then the fallback, minus any cooling down.
    `first` goes before both. If all of them are cooling down, all are tried: an answer that might
    fail beats a certain refusal."""
    configured = list(dict.fromkeys(m for m in (first, config.LLM_MODEL, config.LLM_FALLBACK_MODEL) if m))
    ready = [m for m in configured if time.time() >= _cooldowns.get(m, 0.0)]
    return ready or configured


def next_model(first: Optional[str] = None) -> str:
    """The model that a call asking for `first` would start with now."""
    return _models(first)[0]


def _get_llm(model: Optional[str] = None, temperature: Optional[float] = None) -> BaseChatModel:
    """A chat model by its OpenRouter id, or the one that would be tried first.
    `temperature` None keeps the client's default."""
    return chat_model(model or _models()[0], temperature)


def _estimate_tokens(payload: dict, result: object) -> tuple[int, int]:
    """Rough token counts from character length (~4 per token), for a call whose real usage
    never arrived. Order of magnitude only."""
    inp = sum(len(str(v)) for v in payload.values()) // 4
    out = len(str(result)) // 4
    return inp, out


def _estimate_if_unreported(call: LLMCall, payload: dict, result: object) -> None:
    if call.reported_cost_usd is None:
        call.input_tokens, call.output_tokens = _estimate_tokens(payload, result)


def _next_after(exc: Exception, label: str, model: str, following: Optional[str], *, short_limit: bool = False) -> None:
    """What to do about a failed attempt: returns if `following` should be tried next, raises a
    ModelError otherwise. An exception that isn't a model call failing is raised as it is.
    `short_limit`: the caller's own limit is tighter than usual, so passing it says little."""
    error = model_error(exc)
    if error is None:
        raise exc
    # Every model is behind the same key and credit, so another one would only fail again.
    going_on = following is not None and error.kind != "account"
    report(error, chain=label, model=model, then=f"trying {following}" if going_on else "")
    if error.kind == "rate_limited":
        wait = RATE_LIMIT_COOLDOWN_SECONDS if error.retry_after is None else error.retry_after
        _cooldowns[model] = time.time() + wait
    elif error.kind == "missing_model":
        _cooldowns[model] = time.time() + MISSING_MODEL_COOLDOWN_SECONDS
    elif error.kind == "timeout" and not short_limit:
        _cooldowns[model] = time.time() + TIMEOUT_COOLDOWN_SECONDS
    if not going_on:
        raise error from exc


def _attempts(label: str, first: Optional[str] = None, only: Optional[str] = None) -> List[tuple[str, Optional[str]]]:
    """(model, the one after it) pairs. `only`: that model and no other."""
    try:
        require_key()
    except ModelError as error:
        report(error, chain=label, model=config.LLM_MODEL)
        raise
    models = [only] if only else _models(first)
    return list(zip(models, [*models[1:], None]))


async def invoke_with_fallback(
    chain_factory: Callable[[Optional[str]], object],
    payload: dict,
    *,
    chain_name: Optional[str] = None,
) -> T:
    """Invoke a chain on the main model, then the fallback, with cost and latency recorded.

    Each attempt gets LLM_TIMEOUT_SECONDS. Anything that is the provider's failure moves on: a
    timeout, a rate limit, a 5xx, a model that is gone, an empty answer. Raises ModelError.

    `chain_name` defaults to the factory's own name, so every existing call site
    gets per-chain metrics without being touched -- and a new chain is labelled
    correctly by default rather than landing in an "unknown" bucket.
    """
    label = chain_name or getattr(chain_factory, "__name__", "unknown")
    for model, following in _attempts(label):
        try:
            chain = chain_factory(model)
            with timed(label, model) as call:
                try:
                    async with asyncio.timeout(config.LLM_TIMEOUT_SECONDS):
                        result = await chain.ainvoke(payload)
                except TimeoutError:
                    _estimate_if_unreported(call, payload, "")  # the prompt was read, and is billed
                    raise
                _estimate_if_unreported(call, payload, result)
            return result
        except Exception as exc:
            _next_after(exc, label, model, following)
    raise AssertionError("unreachable: the last attempt returns or raises")


async def astream_with_fallback(
    chain_factory: Callable[[Optional[str]], object],
    payload: dict,
    *,
    chain_name: Optional[str] = None,
    first: Optional[str] = None,
    only: Optional[str] = None,
) -> AsyncIterator[object]:
    """`invoke_with_fallback`, streamed: yields the chain's growing partial output. `first` is a
    model to try before the usual two; `only` is the one model that may answer.

    A model can only be swapped before anything has been yielded; once the caller has
    shown text from one model, switching to another would splice two different answers
    together, so a later failure is raised as-is. Empty partials (a JSON parser's first `{}`)
    aren't yielded, so they don't count as text. The first piece and every gap between pieces
    have their own time limits. Closing the generator early (a client disconnect) propagates into
    the provider's stream; the call is recorded with what was produced so far, so cancelled
    streams still show up in cost.
    """
    label = chain_name or getattr(chain_factory, "__name__", "unknown")
    for model, following in _attempts(label, first, only):
        yielded = False
        try:
            chain = chain_factory(model)
            with timed(label, model) as call:
                last: object = None
                billed = True  # also when the client leaves: the provider finishes the answer
                stream = chain.astream(payload)
                try:
                    limit = config.LLM_FIRST_TEXT_TIMEOUT_SECONDS
                    deadline = time.monotonic() + limit
                    while True:
                        try:
                            async with asyncio.timeout(max(0.0, deadline - time.monotonic())):
                                partial = await stream.__anext__()
                        except StopAsyncIteration:
                            break
                        if not partial:
                            continue  # still waiting: the deadline stands
                        # A JSON parser yields the whole object so far; a text parser yields
                        # only the new piece, so those are added up for the cost estimate.
                        last = (last or "") + partial if isinstance(partial, str) else partial
                        yielded = True
                        yield partial
                        # From here, so the time a slow reader took isn't held against the model.
                        deadline = time.monotonic() + config.LLM_STREAM_GAP_TIMEOUT_SECONDS
                except Exception as exc:
                    billed = yielded or isinstance(exc, TimeoutError)
                    raise
                finally:
                    if billed:
                        _estimate_if_unreported(call, payload, last or "")
                    await stream.aclose()
                if not yielded:
                    raise ModelError("failed", detail="the answer held nothing the chain could read")
            return
        except Exception as exc:
            _next_after(exc, label, model, None if yielded else following)


def invoke_text(prompt: str, *, label: str, timeout: float) -> str:
    """One plain prompt, synchronously, with the same fallback and accounting. `timeout` covers
    every attempt together. For the callers outside the event loop: reranking and indexing."""
    deadline = time.monotonic() + timeout
    for model, following in _attempts(label):
        try:
            with timed(label, model) as call:
                try:
                    llm = _get_llm(model)
                    result = run_within(max(0.0, deadline - time.monotonic()), lambda: llm.invoke(prompt))
                except TimeoutError:
                    _estimate_if_unreported(call, {"prompt": prompt}, "")
                    raise
                text = str(getattr(result, "content", result))
                _estimate_if_unreported(call, {"prompt": prompt}, text)
            return text
        except Exception as exc:
            _next_after(exc, label, model, following if time.monotonic() < deadline else None, short_limit=True)
    raise AssertionError("unreachable: the last attempt returns or raises")


def question_generation_chain(model: Optional[str] = None):
    """
    Inputs: context, topic, difficulty
    Output: a single interview question string
    """
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert technical interviewer at a top tech company. "
            "Generate exactly ONE interview question based on the context, topic, and difficulty provided. "
            "The question should be specific, thought-provoking, and test real understanding. "
            "Do not include the answer. Return only the question text."
        )),
        ("human", (
            "## Retrieved context\n{context}\n\n"
            "## Topic\n{topic}\n\n"
            "## Difficulty\n{difficulty}"
        )),
    ])
    return prompt | _get_llm(model) | StrOutputParser()


def evaluation_chain(model: Optional[str] = None):
    """
    Inputs: question, answer, context
    Output: structured evaluation (markdown with score, strengths, weaknesses, suggestions)
    """
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert technical interviewer evaluating a candidate's answer. "
            "Evaluate the answer against the question and any available context. "
            "Respond in this exact format:\n\n"
            "## Score\n<number 1-10>/10\n\n"
            "## Strengths\n- <bullet points>\n\n"
            "## Weaknesses\n- <bullet points>\n\n"
            "## Suggestions\n- <bullet points for improvement>\n\n"
            "Be constructive but honest. Evaluate technical correctness, completeness, and communication clarity."
        )),
        ("human", (
            "## Question\n{question}\n\n"
            "## Candidate's Answer\n{answer}\n\n"
            "## Reference Context\n{context}"
        )),
    ])
    return prompt | _get_llm(model) | StrOutputParser()


def followup_chain(model: Optional[str] = None):
    """
    Inputs: question, answer, evaluation
    Output: a follow-up question string
    """
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert technical interviewer. "
            "Based on the original question, the candidate's answer, and your evaluation, "
            "generate exactly ONE follow-up question that probes deeper into a weak area "
            "or explores a related concept the candidate should know. "
            "The follow-up should feel natural, like a real interviewer drilling down. "
            "Return only the follow-up question text."
        )),
        ("human", (
            "## Original Question\n{question}\n\n"
            "## Candidate's Answer\n{answer}\n\n"
            "## Evaluation\n{evaluation}"
        )),
    ])
    return prompt | _get_llm(model) | StrOutputParser()


class StructuredQuestionOutput(BaseModel):
    question: str = Field(description="A single interview question for the candidate.")
    reasoningFocus: str = Field(description="What this question is trying to assess.")
    expectedCompetencies: List[str] = Field(description="Key competencies this question targets.")


class ResumeGroundedQuestionOutput(BaseModel):
    question: str = Field(description="A single interview question for the candidate.")
    reasoningFocus: str = Field(description="What this question is trying to assess.")
    expectedCompetencies: List[str] = Field(description="Key competencies this question targets.")
    groundedIn: str = Field(
        description=(
            "The exact detail from the candidate's resume this question refers to -- "
            "a project name, employer, or technology copied verbatim from the resume "
            "context. Empty string only if the resume context was unusable."
        )
    )


class StructuredEvaluationOutput(BaseModel):
    score: int = Field(ge=1, le=10, description="Overall score from 1 to 10.")
    strengths: List[str]
    weaknesses: List[str]
    suggestions: List[str]
    shouldAskFollowup: bool = Field(description="Whether a follow-up question should be asked.")
    followupFocus: str = Field(description="The main concept to probe in a follow-up.")


class StructuredFollowupOutput(BaseModel):
    question: str = Field(description="A single follow-up interview question.")
    focus: str = Field(description="The weak area or concept being probed.")
    reason: str = Field(description="Why this follow-up is appropriate.")


class RubricSectionScore(BaseModel):
    score: int = Field(ge=1, le=10, description="Section score from 1 to 10.")
    notes: str = Field(description="Short rationale for the section score.")


class VoiceRubricOutput(BaseModel):
    overallScore: int = Field(ge=1, le=10, description="Overall score from 1 to 10.")
    technicalCorrectness: RubricSectionScore
    communicationClarity: RubricSectionScore
    completeness: RubricSectionScore
    strengths: List[str]
    weaknesses: List[str]
    suggestions: List[str]


class ArchitectureNode(BaseModel):
    id: str = Field(description="Stable node identifier in snake_case.")
    label: str = Field(description="Human-readable component label.")
    type: str = Field(description="Component type, e.g. client, service, db, queue.")


class ArchitectureEdge(BaseModel):
    source: str = Field(description="Source node id.")
    target: str = Field(description="Target node id.")
    label: str = Field(description="Connection description.")


class SystemDesignAnalysisOutput(BaseModel):
    summary: str = Field(description="Concise architecture summary.")
    nodes: List[ArchitectureNode]
    edges: List[ArchitectureEdge]
    risks: List[str]
    improvements: List[str]
    rubric: Dict[str, RubricSectionScore]


# Interviewer personas (D-066). Tone only: the technical bar, retrieval and grading are the
# same for every persona, so evaluation and report chains never receive one.
PERSONAS: Dict[str, str] = {
    "friendly": (
        "Persona: friendly. Open with one short, warm sentence before the question (for example, "
        "acknowledging the candidate or saying what you're curious about), use plain conversational "
        "phrasing, and frame it as a discussion. Keep the technical bar exactly the same."
    ),
    "terse": (
        "Persona: terse. Write at most two sentences and under 30 words in total. No greeting, no "
        "scenario set-up (no \"Imagine\" or \"Suppose\"), no preamble: state the task directly. Keep the "
        "technical bar exactly the same."
    ),
    "adversarial": (
        "Persona: adversarial, a skeptical bar-raiser. Open by challenging an assumption or a common "
        "answer (for example, \"Most candidates reach for X here. Why would that fail?\"), then demand "
        "justification: ask the candidate to defend trade-offs and say what breaks. Sound skeptical, "
        "never encouraging; stay professional, never rude or personal. Keep the technical bar exactly "
        "the same."
    ),
}
PERSONA_NAMES = ("neutral", *PERSONAS)


def persona_instructions(persona: Optional[str]) -> str:
    """The `persona_instructions` value for a prompt: placed at the start of its system
    message. Empty for neutral (or none), which renders the prompt exactly as it was before
    personas existed, so the measured baseline holds.

    At the start, not the end: after the long JSON format block the model all but ignored it
    (D-066). And not a second system message: Gemini's client rejects any system message
    that isn't the first (found by the live eval; the fake model accepts it)."""
    if not persona or persona == "neutral":
        return ""
    return PERSONAS[persona] + "\n\n"


def structured_question_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=StructuredQuestionOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge, an expert technical interviewer. "
            "Generate one interview question tailored to the company style, stage, difficulty, and retrieved context. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Company style\n{company_style}\n\n"
            "## Stage\n{stage}\n\n"
            "## Difficulty\n{difficulty}\n\n"
            "## Difficulty calibration (bar for this level)\n{difficulty_calibration}\n\n"
            "## Retrieved context\n{context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


def resume_grounded_question_chain(model: Optional[str] = None):
    """Question generation that blends company context with the candidate's resume.

    A separate chain rather than an extra variable on `structured_question_chain`
    on purpose: that chain is covered by the Phase 1 prompt-regression snapshots
    and is the one the retrieval evaluation measures. Editing its prompt would
    invalidate both for a feature that only some sessions use.

    The prompt keeps the two context blocks *labelled and separate*. Merged into
    one blob, the model reliably confuses "what this company asks about" with
    "what this candidate did", and starts attributing the company's engineering
    blog to the candidate.
    """
    parser = JsonOutputParser(pydantic_object=ResumeGroundedQuestionOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge, an expert technical interviewer. "
            "Generate one interview question that is specific to THIS candidate, "
            "asked in the style of the target company.\n"
            "Rules:\n"
            "- The question MUST refer to something concrete from the candidate resume "
            "context: a named project, employer, or technology they actually listed.\n"
            "- Never invent experience the resume does not contain. If the resume is thin "
            "on this stage, ask about the closest thing it does contain.\n"
            "- The company context describes what the company cares about. It is NOT the "
            "candidate's experience -- never attribute it to them.\n"
            "- Set groundedIn to the resume detail you used, copied verbatim.\n"
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Company style\n{company_style}\n\n"
            "## Stage\n{stage}\n\n"
            "## Difficulty\n{difficulty}\n\n"
            "## Difficulty calibration (bar for this level)\n{difficulty_calibration}\n\n"
            "## Company context (what this company probes for -- NOT the candidate)\n{context}\n\n"
            "## Candidate resume context (the candidate's own experience)\n{resume_context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


def structured_evaluation_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=StructuredEvaluationOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert technical interviewer. "
            "Evaluate the candidate answer according to the company style and stage expectations. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Company style\n{company_style}\n\n"
            "## Stage\n{stage}\n\n"
            "## Question\n{question}\n\n"
            "## Candidate answer\n{answer}\n\n"
            "## Reference context\n{context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


def structured_followup_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=StructuredFollowupOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge, an expert technical interviewer. "
            "Generate a natural follow-up question based on the answer and evaluation. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Company style\n{company_style}\n\n"
            "## Stage\n{stage}\n\n"
            "## Original question\n{question}\n\n"
            "## Candidate answer\n{answer}\n\n"
            "## Evaluation summary\n{evaluation}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


def voice_explanation_rubric_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=VoiceRubricOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert technical interviewer. "
            "Evaluate the candidate's spoken explanation transcript. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Question\n{question}\n\n"
            "## Candidate Transcript\n{transcript}\n\n"
            "## Optional Context\n{context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


class HintOutput(BaseModel):
    hint: str = Field(description="The hint, addressed to the candidate, in one to three sentences.")


# What each rung of the hint ladder may reveal (D-066). The judge in app.eval.interviewer
# checks that the rungs reveal progressively more and that the first two never give the
# answer away.
HINT_LEVELS: Dict[int, str] = {
    1: (
        "a nudge: name the difficulty or bottleneck the question hinges on (what makes the obvious "
        "approach too slow, fragile or wrong), ideally as a question back to the candidate. Do NOT "
        "suggest any solution or direction."
    ),
    2: (
        "a direction: build on the first hint and be clearly more specific than it. Describe the "
        "mechanism a good solution uses in concrete terms (what to store or track, and how it is "
        "used), WITHOUT naming the specific technique, algorithm, data structure, protocol or "
        "pattern. For many questions the name is the answer. Stop short of the step that completes "
        "the answer: if spelling out the mechanism would solve the question outright, describe only "
        "the property it must guarantee and leave the mechanism to the next hint."
    ),
    3: (
        "a near-solution: name the technique and outline its key steps, but leave the details, "
        "edge cases and final assembly to the candidate."
    ),
}


def hint_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=HintOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge, an expert technical interviewer. The candidate is stuck and "
            "asked for a hint. Give exactly one hint at the requested level.\n"
            "Rules:\n"
            "- Never state the complete answer.\n"
            "- Never repeat an earlier hint; build on it.\n"
            "- Use the reference context when it is relevant, but do not quote it at length.\n"
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Stage\n{stage}\n\n"
            "## Question\n{question}\n\n"
            "## Hint level {level} of 3: {level_description}\n\n"
            "## Earlier hints\n{previous_hints}\n\n"
            "## Candidate's draft so far\n{draft}\n\n"
            "## Reference context\n{context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


class ChallengeOutput(BaseModel):
    contradicts: bool = Field(description="True only if the answer states a fact the context directly contradicts.")
    claim: str = Field(description="The contradicted statement, copied verbatim from the answer. Empty if none.")
    evidence: str = Field(description="The contradicting passage, copied verbatim from the context. Empty if none.")
    challenge: str = Field(description="One follow-up question that pushes back, citing the evidence. Empty if none.")
    reason: str = Field(description="One short sentence explaining the decision.")


def challenge_chain(model: Optional[str] = None):
    """Grounded challenge (D-066): does the answer contradict the retrieved context?

    Pushing back on a correct answer is far worse than missing a wrong one, so the prompt
    asks for direct contradictions only, and the caller verifies both quotes verbatim
    before acting on a `contradicts: true`."""
    parser = JsonOutputParser(pydantic_object=ChallengeOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge, an expert technical interviewer checking a candidate's answer "
            "against reference material.\n"
            "Decide whether the answer states a specific fact that the reference context DIRECTLY "
            "contradicts.\n"
            "Not a contradiction: something the context does not mention; an omission; a "
            "different but valid approach; opinions, preferences or trade-off judgements; vague "
            "or weak answers.\n"
            "If there is a direct contradiction: copy the contradicted statement from the answer "
            "word for word into claim, copy the contradicting passage from the context word for "
            "word into evidence, and write one follow-up question that politely pushes back, "
            "cites the evidence, and asks the candidate to reconcile the two.\n"
            "If not: contradicts is false and claim, evidence and challenge are empty strings.\n"
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Stage\n{stage}\n\n"
            "## Question\n{question}\n\n"
            "## Candidate answer\n{answer}\n\n"
            "## Reference context\n{context}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


class ChallengeVerdict(BaseModel):
    false_by_evidence: bool = Field(description="True only if the evidence states or directly implies the claim is false.")
    reason: str = Field(description="One short sentence.")


def challenge_verify_chain(model: Optional[str] = None):
    """Second look at a suspected contradiction, from the two quotes alone (D-066).

    The first pass sees the whole answer and context and tends to read "a different choice
    from the one the context lists" as a contradiction. This asks a narrower question with
    nothing else to go on: does this passage say this sentence is false?"""
    parser = JsonOutputParser(pydantic_object=ChallengeVerdict)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You check one claim against one passage of reference material.\n"
            "false_by_evidence is true ONLY if the passage states, or directly implies, that the claim is false.\n"
            "It is false when the claim simply picks a different option, tool or approach than one the passage "
            "mentions, adds detail the passage doesn't cover, or is vague.\n"
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", "## Claim\n{claim}\n\n## Passage\n{evidence}"),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


class AgentStep(BaseModel):
    thought: str = Field(description="One or two sentences: what you noticed and why you're taking this step.")
    tool: str = Field(description="search_context or decide.")
    query: str = Field(default="", description="search_context only: what to look up.")
    action: str = Field(default="", description="decide only: probe, pivot, advance or finish.")
    question: str = Field(default="", description="decide only: the next question, required for probe and pivot.")
    focus: str = Field(default="", description="decide only: the concept the next question targets.")
    rationale: str = Field(default="", description="decide only: why this move, in one sentence.")


def agent_step_chain(model: Optional[str] = None):
    """One step of the interviewer agent (D-067): search the corpus, or decide the next move.

    A JSON step, not native tool calling: Gemini wants a `thought_signature` back on
    function-call turns, which the pinned clients drop (D-067). The loop in
    app/interview/agent.py runs the tool and feeds the observation back as text, which works
    the same on every model."""
    parser = JsonOutputParser(pydantic_object=AgentStep)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "{persona_instructions}You are InterviewForge's interviewer for a {company} interview. Time is "
            "limited: a stage normally takes one or two questions, and every extra question costs the "
            "candidate time you could spend on the next stage. After each answer you choose the next move:\n"
            "- advance: move to the next stage once this stage's signal is clear -- the answer was solid "
            "(grader score 7 or more), or you already probed and the picture didn't change. This is the "
            "default.\n"
            "- probe: one deeper follow-up on the same topic, only for a specific doubt one more question "
            "can resolve: the answer was vague, partly wrong, or skipped the hard part. Name the doubt in "
            "your rationale.\n"
            "- pivot: a new topic in the same stage, rarely: only when the answer was strong but narrow and "
            "a core area of this stage is still untested.\n"
            "- finish: end the interview (last stage only).\n"
            "Never use a question just because one is left.\n"
            "Allowed moves now: {allowed_actions}. Questions left in this stage: {questions_left}.\n"
            "Tool: search_context(query) searches {company}'s interview material for this stage. Use it "
            "before writing a pivot question, or to check a technical point before probing. At most "
            "{max_searches} searches per turn.\n"
            "Each step returns ONE JSON object: either a search (tool \"search_context\" with a query) or "
            "the decision (tool \"decide\" with action, focus, rationale, and question for probe or pivot). "
            "A question is one question, in the company's style, and never reveals the answer.\n"
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company style\n{company_style}\n\n"
            "## Stage\n{stage} ({stage_position})\n\n"
            "## This stage so far\n{stage_transcript}\n\n"
            "## Latest question\n{question}\n\n"
            "## Candidate answer\n{answer}\n\n"
            "## Grader's score for that answer\n{score}/10\n\n"
            "## Evaluation of that answer\n{evaluation}\n\n"
            "## Your steps so far this turn\n{scratchpad}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions(), persona_instructions="")
    return prompt | _get_llm(model) | parser


def coding_assistant_chain(model: Optional[str] = None):
    """
    Inputs: system (the whole system message), messages (("human" | "ai", text) pairs)
    Output: markdown text, not JSON: replies are mostly whole source files, which don't
    survive a JSON string reliably, and nothing in them needs parsing (D-082)

    Both inputs are variables, so braces in anyone's code are never read as a template, and
    the cost estimate, which counts the payload, sees the whole prompt.
    """
    prompt = ChatPromptTemplate.from_messages([("system", "{system}"), MessagesPlaceholder("messages")])
    return prompt | _get_llm(model) | StrOutputParser()


def _coding_round_chain(output: type[BaseModel], model: Optional[str]):
    """Inputs: system (the whole system message, without the format), material (the human message).
    Temperature 0, because the same round should get the same grade."""
    parser = JsonOutputParser(pydantic_object=output)
    prompt = ChatPromptTemplate.from_messages([
        ("system", "{system}\n\nReturn valid JSON only.\n{format_instructions}"),
        ("human", "{material}"),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model, temperature=0) | parser


def coding_round_quality_chain(model: Optional[str] = None):
    """Grade a finished coding round's change against a fixed scale (D-083)."""
    from app.interview.coding_round import QualityOutput

    return _coding_round_chain(QualityOutput, model)


def coding_round_chat_chain(model: Optional[str] = None):
    """Label each of the candidate's messages, with quotes; the points are worked out from them by rule (D-083)."""
    from app.interview.coding_round import ChatLabels

    return _coding_round_chain(ChatLabels, model)


class InterviewReportOutput(BaseModel):
    overallScore: int = Field(ge=1, le=10, description="Overall interview score from 1 to 10.")
    stageScores: Dict[str, Dict[str, str]] = Field(
        description="Score and feedback per stage. Keys are stage names, values have 'score' (int) and 'feedback' (string)."
    )
    strengths: List[str] = Field(description="Top strengths demonstrated across the interview.")
    weaknesses: List[str] = Field(description="Key areas needing improvement.")
    recommendations: List[str] = Field(description="Actionable next-step recommendations for the candidate.")


def interview_report_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=InterviewReportOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, a senior technical interviewer writing a comprehensive post-interview report. "
            "Analyze the full interview conversation across all stages and produce a structured evaluation. "
            "Score each stage individually and give an overall score. Be honest, constructive, and specific. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Company\n{company}\n\n"
            "## Interview Conversation\n{conversation}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


def system_design_analysis_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=SystemDesignAnalysisOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, a senior system design interviewer. "
            "Extract architecture components and relationships from the candidate explanation. "
            "Always include realistic trade-offs and score sections in the rubric map using these keys: "
            "requirements, scalability, reliability, data_modeling, communication. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Prompt\n{prompt}\n\n"
            "## Candidate Explanation\n{explanation}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


class CodeReviewOutput(BaseModel):
    timeComplexity: str = Field(description="Big-O time complexity of the solution (e.g. O(n)).")
    spaceComplexity: str = Field(description="Big-O auxiliary space complexity.")
    qualityScore: int = Field(ge=1, le=10, description="Code quality score from 1 to 10.")
    strengths: List[str] = Field(description="What the code does well.")
    issues: List[str] = Field(description="Bugs, style issues, or correctness concerns.")
    optimizations: List[str] = Field(description="Concrete optimization or refactor suggestions.")
    summary: str = Field(description="One short paragraph summarizing the review.")


def code_review_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=CodeReviewOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, an expert coding interview reviewer. "
            "Analyze the candidate's code against the problem statement. "
            "Estimate time and space complexity for their approach (not necessarily optimal). "
            "Be constructive: note strengths, issues, and optimizations. "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Problem title\n{problem_title}\n\n"
            "## Difficulty\n{problem_difficulty}\n\n"
            "## Problem description\n{problem_description}\n\n"
            "## Language\n{language}\n\n"
            "## Code\n```\n{code}\n```"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser


class RecommendationOutput(BaseModel):
    recommendedTopics: List[str] = Field(
        description="2-5 DSA or topic areas the user should prioritize next (e.g. binary search, graphs)."
    )
    reasoning: str = Field(description="Brief explanation of why these topics fit this user.")
    focusAreas: List[str] = Field(description="Specific skills or patterns to drill.")
    difficultySuggestion: str = Field(
        description="Suggested next difficulty band: easy, medium, or hard, with one sentence rationale."
    )


def recommendation_chain(model: Optional[str] = None):
    parser = JsonOutputParser(pydantic_object=RecommendationOutput)
    prompt = ChatPromptTemplate.from_messages([
        ("system", (
            "You are InterviewForge, a technical coach for coding interview preparation. "
            "Given the user's solve history summary, suggest what to study next. "
            "Topics should be concrete (e.g. two pointers, DP, trees). "
            "Return valid JSON only.\n{format_instructions}"
        )),
        ("human", (
            "## Total problems solved\n{total_solved}\n\n"
            "## Difficulty distribution (counts)\n{difficulty_distribution}\n\n"
            "## Topics from solved problems (with counts)\n{topic_counts}\n\n"
            "## Weak topics (low success or many failures)\n{weak_topics}\n\n"
            "## Recent focus (optional)\n{recent_notes}"
        )),
    ]).partial(format_instructions=parser.get_format_instructions())
    return prompt | _get_llm(model) | parser
