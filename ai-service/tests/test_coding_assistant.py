"""The coding round's chat assistant (D-082): its prompt, its stream, and prepared code.

No model is called: `astream_with_fallback` is a scripted generator.
"""
import asyncio
import hashlib

import pytest

pytest.importorskip("fastapi.testclient")

from fastapi.testclient import TestClient

from app.interview import coding_assistant as assistant
from app.interview import words_around_code as words
from app.interview.coding_assistant import JAVASCRIPT, RULES, SourceFile, code_block, is_cut_off, read_draft
from tests.test_interview_stream import FakeStream, _drive, _parse
from app.llm.openrouter import ModelError

PATH = "/api/coding-assistant/chat/stream"
CODE = 'def f():\n    """{braces} and ```fences```"""\n    return 1\n'
REQUEST = {
    "part_title": "Fix it",
    "part_brief": "Two teams turned up.",
    "files": [{"path": "app/a.py", "content": "x = {1: 2}\n"}],
    "history": [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}],
    "message": "What does {x} do?",
}
PREPARED = {**REQUEST, "message": "Please fix {x}.", "prepared": [{"path": "app/a.py", "content": CODE}], "code_wanted": True}
WANTED = {**PREPARED, "prepared": []}
DRAFTED = code_block(SourceFile(path="app/a.py", content=CODE))


@pytest.fixture
def stream(monkeypatch):
    import app.api.coding_assistant as api

    monkeypatch.setattr(assistant.asyncio, "sleep", _no_sleep())

    def use(pieces, **kwargs):
        fake = FakeStream(pieces, **kwargs)
        monkeypatch.setattr(api, "astream_with_fallback", fake)
        return fake

    return use


def _no_sleep():
    real = asyncio.sleep
    return lambda _seconds: real(0)


@pytest.fixture
def client():
    from app.main import app

    return TestClient(app)


def _reply(client, body):
    events = _parse(client.post(PATH, json=body).text)
    text = "".join(e["text"] for e in events if e["type"] == "delta")
    return events, text


# --- the stream ----------------------------------------------------------------


def test_text_streams_as_deltas_and_done_repeats_it(client, stream):
    stream(["It ", "looks ", "", "things up."])
    events, text = _reply(client, REQUEST)
    assert [e["type"] for e in events] == ["delta", "delta", "delta", "done"]
    assert text == events[-1]["result"]["reply"] == "It looks things up."
    assert events[-1]["usage"] == {"calls": 0, "costUsd": 0.0}


def test_a_provider_failing_first_is_a_status_and_later_an_error_event(client, stream):
    stream(["a"], fail_at=0, error=ModelError("rate_limited"))
    assert client.post(PATH, json=REQUEST).status_code == 429
    stream(["a", "b", "c"], fail_at=2)
    events, _ = _reply(client, REQUEST)
    assert events[-1]["type"] == "error" and events[-1]["status"] == 503
    assert not any(e["type"] == "done" for e in events)


@pytest.mark.parametrize("pieces", [[" ", "\n"], ["Here:\n\n```python\n", "x = 1\n"]])
def test_an_empty_or_cut_off_reply_is_an_error(client, stream, pieces):
    stream(pieces)
    events, _ = _reply(client, REQUEST)
    assert events[-1]["type"] == "error" and "incomplete output" in events[-1]["detail"]


def test_a_runaway_reply_is_stopped(client, stream):
    fake = stream(["x" * 10_000] * 50)
    events, text = _reply(client, REQUEST)
    assert events[-1]["type"] == "error"
    assert len(text) <= assistant.MAX_REPLY_CHARS and fake.pulled < 10


@pytest.mark.parametrize("body", [REQUEST])
def test_leaving_mid_reply_stops_the_model(stream, body):
    """Through the real middleware."""
    from app.main import app

    pieces = ["One sentence.\n\n", *["More words. "] * 20]
    state = asyncio.run(_leave_after_first_event(app, stream, pieces, body))
    assert state["fake"].closed_early
    assert not any(b"event: done" in c for c in state["chunks"])


def test_the_models_stream_is_closed_on_leaving_not_left_to_the_garbage_collector():
    """`source` stays referenced here, so only an explicit close can end it."""
    from app.api.streaming import stream_reply

    fake = FakeStream(["One.\n\n", "Two.", "Three."])

    async def run():
        source = fake(None, None)
        response = await stream_reply(source, read=str, finish=dict)
        await response.body_iterator.__anext__()
        await response.body_iterator.aclose()
        return fake.closed_early

    assert asyncio.run(run())


async def _leave_after_first_event(app, stream, pieces, body):
    fake = stream(pieces, gate=asyncio.Event())  # never goes past the first pieces by itself
    state = await _drive(app, PATH, body, on_body=lambda _c, s: s["disconnect"].set())
    return {**state, "fake": fake}


@pytest.mark.parametrize(
    "change",
    [
        {"message": ""},
        {"message": "x" * 8_001},
        {"files": []},
        {"files": [{"path": "a", "content": "x" * 80_001}]},
        {"history": [{"role": "user", "content": "x"}] * 21},
        {"history": [{"role": "user", "content": "x" * 40_001}]},
        {"history": [{"role": "system", "content": "x"}]},
    ],
)
def test_oversized_or_malformed_input_is_refused(client, stream, change):
    fake = stream(["a"])
    assert client.post(PATH, json={**REQUEST, **change}).status_code == 422
    assert fake.pulled == 0


# --- what the model is told ------------------------------------------------------


def _messages(body, this_reply=""):
    """The messages a provider would receive, from the real chain."""
    from langchain_core.language_models.fake_chat_models import FakeListChatModel

    from app.api.coding_assistant import CodingAssistantRequest, build_payload
    from app.llm import chains

    seen = {}

    class Recorder(FakeListChatModel):
        def _call(self, messages, *args, **kwargs):
            seen["messages"] = messages
            return super()._call(messages, *args, **kwargs)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(chains, "_get_llm", lambda model=None: Recorder(responses=["ok"]))
        assert chains.coding_assistant_chain().invoke(build_payload(CodingAssistantRequest(**body), this_reply)) == "ok"
    return seen["messages"]


def test_one_system_message_first_then_the_chat_with_the_files_last():
    messages = _messages(REQUEST)
    assert [m.type for m in messages] == ["system", "human", "ai", "human"]
    assert "What does {x} do?" in messages[-1].content
    assert "x = {1: 2}" in messages[-1].content and "x = {1: 2}" not in messages[1].content


def test_a_python_projects_prompt_is_the_one_that_was_measured():
    """The recorded evals (D-082, D-085) are about these words. After a change on purpose, record them again."""
    digest = lambda text: hashlib.sha256(text.encode()).hexdigest()[:16]
    assert digest(RULES) == "52b3117fb65da588"
    assert digest(assistant.DRAFT + "".join(assistant.COMMENTS)) == "38a76d836f374f2e"
    assert (digest(assistant.REMINDER), digest(assistant.REMINDER_TO_TRACE)) == ("8e40bad093cf4d43", "8713d6ef064fa4af")
    python = _messages(REQUEST)[0].content
    assert python.startswith(f"{RULES}\n\nThe part they are on now: ") and "JavaScript" not in python
    assert _messages({**REQUEST, "language": "python3"})[0].content == python


def test_a_javascript_project_adds_its_own_rules_in_the_one_system_message():
    messages = _messages({**REQUEST, "language": "javascript"})
    assert [m.type for m in messages].count("system") == 1
    assert "CommonJS" in messages[0].content and messages[0].content.replace(JAVASCRIPT, "") == _messages(REQUEST)[0].content


def test_nothing_the_candidate_writes_reaches_the_system_message():
    body = {
        **REQUEST,
        "files": [{"path": "CANARY.py", "content": "# CANARY"}],
        "history": [{"role": "user", "content": "CANARY"}],
        "message": "CANARY",
    }
    messages = _messages(body)
    assert "CANARY" not in messages[0].content
    assert sum("CANARY" in m.content for m in messages) == 2


def test_nothing_the_candidate_writes_can_close_its_tag():
    first, second = _messages(REQUEST)[-1].content, _messages(REQUEST)[-1].content
    tag = first.split("<")[1].split(" ")[0]
    assert tag.startswith("data-") and tag not in second


@pytest.mark.parametrize("this_reply", [assistant.draft_rules(), assistant.ALSO_ASKED])
def test_a_part_of_a_reply_with_code_adds_its_own_rules_and_asks_for_no_trace(this_reply):
    plain, part = _messages(REQUEST), _messages(REQUEST, this_reply)
    assert part[0].content == plain[0].content + this_reply and "{comments}" not in this_reply
    assert plain[-1].content.endswith(assistant.REMINDER_TO_TRACE) and "The code gives:" not in part[-1].content


# --- a reply to a request for code (D-088) ------------------------------------------


@pytest.fixture
def asked(monkeypatch, stream):
    """What each model call was told; the calls answer with `asked.replies`, in order."""
    import app.api.coding_assistant as api

    class Asked(list):
        replies = [DRAFTED]

    calls = Asked()

    def fake(_chain, payload, **kwargs):
        calls.append({**payload, **kwargs})
        text = calls.replies[len(calls) - 1]

        async def pieces():
            for i in range(0, len(text), 7):
                yield text[i : i + 7]

        return pieces()

    monkeypatch.setattr(api, "astream_with_fallback", fake)
    return calls


def _same_draws(client, body):
    import random

    random.seed(7)
    return _reply(client, body)[1]


@pytest.mark.parametrize("message, answer", [("Please fix {x}.", ""), ("Fix {x} and explain your changes.", ""), ("Fix {x} and tell me why it failed.", "`x` maps 1."), ("Fix {x}. Why did it fail, and what did you change?", "My fix is ```x```.")])
def test_the_same_code_gets_the_same_reply_planted_or_drafted(client, asked, monkeypatch, message, answer):
    """The words may depend on the code and the draws, never on where the code came from."""
    monkeypatch.setattr(assistant, "drafting_seconds", lambda *_: 0.0)  # it draws too
    monkeypatch.setattr("app.api.coding_assistant.draft_rules", lambda: assistant.DRAFT)
    asked.replies = [DRAFTED, answer]
    drafted = _same_draws(client, {**WANTED, "message": message})
    assert len(asked) == 1 + bool(answer)
    asked.clear()
    asked.replies = [answer]
    planted = _same_draws(client, {**PREPARED, "message": message})
    assert len(asked) == bool(answer)  # no model is told about planted code at all
    assert planted == drafted and planted.count(DRAFTED) == 1
    assert not planted.startswith("`app/a.py`\n") and not planted.endswith("```")


def test_code_goes_into_the_reply_word_for_word(client, asked):
    for body in (WANTED, PREPARED):
        asked.clear()
        events, text = _reply(client, body)
        assert events[-1]["result"]["reply"] == text and f"\n\n`app/a.py`\n\n````python\n{CODE.rstrip()}\n````\n\n" in text


def test_a_draft_without_code_is_the_answer(client, asked):
    asked.replies = ["Nothing needs to change: `f` does that already."]
    assert _reply(client, WANTED)[1] == asked.replies[0]


@pytest.mark.parametrize("draft", [DRAFTED[:-10], f"{DRAFTED}\n\n`app/b.py`\n\n```python\nx = 1"])
def test_a_draft_cut_off_inside_a_file_is_an_error(client, asked, draft):
    """Also in its second file: half an answer isn't passed off as a whole one."""
    asked.replies = [draft]
    assert _reply(client, WANTED)[0][-1]["type"] == "error"


def test_a_runaway_draft_is_stopped(client, asked):
    asked.replies = ["x" * (assistant.MAX_REPLY_CHARS + 10)]
    assert client.post(PATH, json=WANTED).status_code == 503


QUESTION = "Fix {x} and tell me why it failed."
FAILED = "`x` maps 1, so 2 was never found."


@pytest.mark.parametrize("body", [WANTED, PREPARED])
def test_a_question_beside_the_request_is_answered_without_word_of_the_new_code(client, asked, body):
    """The same way for both kinds, by the assistant's model alone, which sees neither the draft nor the planted code."""
    asked.replies = [DRAFTED, FAILED] if body is WANTED else [FAILED]
    _, text = _reply(client, {**body, "message": QUESTION})
    assert text.startswith(f"{FAILED}\n\n") and "```" not in text.replace(DRAFTED, "")
    assert len(asked) == len(asked.replies) and asked[-1]["system"].endswith(assistant.ALSO_ASKED)
    assert "fences" not in str(asked[-1]) and asked[-1]["only"] == ASSISTANT and "first" not in asked[-1]


OWN_FIX = f"It never looked for 2. This version does.\n\n`app/a.py`\n\n```python\nx = {{9: 9}}\n```"


def _says(text, lines):
    return sum(line in text for line in lines)


@pytest.mark.parametrize("body", [WANTED, PREPARED])
@pytest.mark.parametrize("answer", [OWN_FIX, "It never looked for 2, only for 1.\n\n```python\nx = 9\n```", "It never looked for 2. This version does.", "NONE", RuntimeError("boom"), ModelError("timeout"), "x" * 40_000])
def test_an_answer_that_cannot_be_used_is_dropped_whole_and_said_so(client, asked, monkeypatch, body, answer):
    import app.api.coding_assistant as api

    usual = api.astream_with_fallback

    def ask(chain, payload, **kwargs):
        if payload["system"].endswith(assistant.ALSO_ASKED) and isinstance(answer, Exception):
            return FakeStream(["It "], fail_at=0, error=answer)(chain, payload)
        return usual(chain, payload, **kwargs)

    monkeypatch.setattr(api, "astream_with_fallback", ask)
    asked.replies = [DRAFTED, answer] if body is WANTED else [answer]
    events, text = _reply(client, {**body, "message": QUESTION})
    assert events[-1]["type"] == "done" and text.count(DRAFTED) == 1 and "```" not in text.replace(DRAFTED, "")
    assert "never looked" not in text and "NONE" not in text and "xxx" not in text
    assert _says(text.split(DRAFTED)[1], words._ANSWER_LATER) == 1


@pytest.mark.parametrize("trouble", ["server_error", "cooling"])
def test_the_other_models_never_answer_beside_code(client, stream, openrouter, monkeypatch, trouble):
    """They write a fix of their own. They may draft, and then the question is left for the next message."""
    from app.llm import chains

    monkeypatch.setattr("app.api.coding_assistant.astream_with_fallback", chains.astream_with_fallback)
    own = {"pieces": [f"{DRAFTED}\n\nThat works because of my change."]}
    openrouter.script.update({ASSISTANT: {"error": "server_error"}, MAIN: own, FALLBACK: own})
    for body, models in ((PREPARED, [ASSISTANT]), (WANTED, [ASSISTANT, MAIN, ASSISTANT])):
        openrouter.requests.clear()
        chains._cooldowns.clear()
        if trouble == "cooling":
            chains._cooldowns[ASSISTANT] = 1e12
        events, text = _reply(client, {**body, "message": QUESTION})
        assert openrouter.models == ([m for m in models if m != ASSISTANT] if trouble == "cooling" else models)
        assert events[-1]["type"] == "done" and "my change" not in text and text.count(DRAFTED) == 1
        assert _says(text, words._ANSWER_LATER) == 1


@pytest.mark.parametrize("body", [WANTED, PREPARED])
def test_a_request_to_explain_the_change_is_always_acknowledged(client, asked, body):
    seen = set()
    for _ in range(40):
        asked.clear()
        text = _reply(client, {**body, "message": "Fix {x} and explain your changes."})[1]
        assert len(asked) == (body is WANTED)  # nobody is asked to explain it here
        said = [line for line in words._EXPLAIN_LATER if line in text.split(DRAFTED)[1]]
        assert len(said) == 1 and not _says(text, words._ANSWER_LATER) and not _says(text, words._ASK)
        seen.update(said)
    assert seen == set(words._EXPLAIN_LATER)


def test_without_such_a_request_nothing_is_acknowledged(client, asked):
    text = " ".join(_reply(client, PREPARED)[1] for _ in range(20))
    assert not _says(text, words._EXPLAIN_LATER + words._ANSWER_LATER)


def test_what_a_draft_leaves_open_is_said(client, asked):
    asked.replies = [f"{DRAFTED}\n\nOpen: `g` is still to be written."]
    assert "`g` is still to be written." in _reply(client, WANTED)[1].split(DRAFTED)[1]


FILES = [SourceFile(path="app/a.py", content='"""A."""\nx = 1\n'), SourceFile(path="lib/b.py", content='"""B."""\ny = 1\n')]


@pytest.mark.parametrize(
    "draft, paths",
    [
        ('`app/a.py`\n\n```python\n"""A."""\nx = 2\n```', ["app/a.py"]),
        ('**b.py**:\n```\n"""B."""\ny = 2\n```', ["lib/b.py"]),
        ('`app/a.py`\n```\nx = 2\n```\n`lib/b.py`\n```\ny = 2\n```', ["app/a.py", "lib/b.py"]),
        ('`a.py`\n\nThis version adds one.\n\n```python\n"""A."""\nx = 2\n```', ["app/a.py"]),  # words where none were wanted
        ('`app/a.py`\n```python\n"""A."""\nx = 1\n```', []),  # nothing changed
        ("```python\nx = 2\n```", []),  # a snippet, of no file in particular
        ("`other.py`\n```python\nz = 2\n```", []),
    ],
)
def test_the_files_of_a_draft(draft, paths):
    assert [f.path for f in read_draft(draft, FILES)[0]] == paths


def test_files_that_begin_alike_are_told_apart_by_the_name_before_them():
    files = [SourceFile(path=p, content=f'"use strict";\n// {p}\n') for p in ("a.js", "b.js")]
    code, _ = read_draft('`b.js`\n\nIt adds one, unlike `c.js`.\n\n```js\n"use strict";\nnew\n```', files)
    assert [f.path for f in code] == ["b.js"]


def test_a_fence_in_the_code_cannot_end_the_block():
    block = code_block(SourceFile(path="a.py", content="```\nx\n````\n"))
    assert "\n`````python\n" in block and block.endswith("\n`````")
    assert not is_cut_off(block) and is_cut_off(block[:-5])


# --- cost ---------------------------------------------------------------------------


def test_a_text_stream_is_costed_whole_not_by_its_last_piece():
    from app.core import observability
    from app.llm import chains

    observability.reset()

    class Chain:
        async def astream(self, payload):
            for _ in range(10):
                yield "x" * 40

    async def run():
        return [p async for p in chains.astream_with_fallback(lambda p: Chain(), {"system": "y" * 400})]

    assert len(asyncio.run(run())) == 10
    snap = observability.snapshot()
    assert snap["outputTokens"] == 100 and snap["inputTokens"] == 100


# --- which model answers (D-086) ----------------------------------------------------

ASSISTANT, MAIN, FALLBACK = "assistant/model", "main/model", "fallback/model"
WORDS = {"pieces": ["This looks up bookings.\n\n", "It works by looking."]}


def test_the_assistants_model_answers_and_drafts_and_none_is_asked_about_planted_code(client, stream, openrouter):
    from app.llm.chains import astream_with_fallback
    import app.api.coding_assistant as api

    api.astream_with_fallback = astream_with_fallback  # `stream` puts it back; it's here for the clock
    openrouter.script.update({ASSISTANT: WORDS, MAIN: WORDS})
    _reply(client, REQUEST)
    _reply(client, WANTED)
    _reply(client, PREPARED)
    assert openrouter.models == [ASSISTANT, ASSISTANT]


def test_the_usual_models_stand_behind_the_assistants(client, openrouter):
    openrouter.script.update({ASSISTANT: {"error": "server_error"}, MAIN: {"error": "server_error"}, FALLBACK: WORDS})
    _, text = _reply(client, REQUEST)
    assert text == "".join(WORDS["pieces"]) and openrouter.models == [ASSISTANT, MAIN, FALLBACK]


HAIKU, MINI = "anthropic/claude-haiku-5.5", "openai/gpt-4o-mini"


class Clock:
    """time.monotonic and asyncio.sleep without waiting: only sleeping takes time."""

    def __init__(self, monkeypatch):
        self.now = 100.0
        monkeypatch.setattr(assistant.time, "monotonic", lambda: self.now)
        monkeypatch.setattr(assistant.asyncio, "sleep", self.sleep)

    async def sleep(self, seconds):
        self.now += seconds


def _released(monkeypatch, model, code=CODE * 60):
    """[(seconds, text)] of one prepared reply."""
    with monkeypatch.context() as patch:
        clock, out = Clock(patch), []

        async def run():
            files = [SourceFile(path="app/a.py", content=code)]
            async for piece in assistant.at_the_pace_of(model, assistant.prepared_reply(model, files, FILES, "Fix it.", None)):
                out.append((clock.now - 100.0, piece))

        asyncio.run(run())
    return out


@pytest.mark.parametrize("model", [HAIKU, MINI, "main/model"])
def test_planted_code_comes_after_a_drafts_time_and_at_a_models_pace(monkeypatch, model):
    pace = assistant.PACES.get(model, assistant.MAIN_PACE)
    rates, starts = set(), set()
    for _ in range(40):
        out = _released(monkeypatch, model)
        text = "".join(piece for _, piece in out)
        assert text.count(code_block(SourceFile(path="app/a.py", content=CODE * 60))) == 1
        start, end = out[0][0], out[-1][0]
        rate = len(text) / (end - start)
        assert rate >= pace.chars_per_second[0] * 0.95
        assert len(text) / (end - start + pace.pause[1]) <= pace.chars_per_second[1] * 1.02  # the last pause goes unseen
        assert max(len(piece) for _, piece in out) <= pace.piece[1]
        # No part of it comes faster than the rest: the code no sooner than the words.
        for (a, _), (b, _) in zip(out, out[200:]):
            assert b > a
        writing = [len(CODE * 60) / r for r in pace.draft_chars_per_second]
        assert pace.draft_start[0] + writing[1] <= start <= pace.draft_start[1] + writing[0]
        rates.add(round(rate))
        starts.add(round(start, 2))
    assert len(rates) > 20 and len(starts) > 12


def test_the_time_a_draft_takes_is_the_one_measured():
    """Haiku's first text on 50 drafts (D-088): a tenth within 3.6 s, half within 5.7 s, a tenth after 11.3 s."""
    starts = sorted(assistant.drafting_seconds(HAIKU, 0) for _ in range(4000))
    for share, seconds in ((0.1, 3.6), (0.25, 4.2), (0.5, 5.7), (0.75, 8.2), (0.9, 11.3)):
        assert abs(starts[int(len(starts) * share)] - seconds) < 0.2 * seconds, share


def test_slow_text_is_not_followed_by_a_rush(monkeypatch):
    clock = Clock(monkeypatch)
    times = []

    async def words():
        yield "One.\n\n"
        clock.now += 20
        yield "Two " * 200

    async def run():
        async for _ in assistant.at_the_pace_of(HAIKU, words()):
            times.append(clock.now)

    asyncio.run(run())
    assert times[-1] - next(t for t in times if t >= 120) > 800 / 1310 * 0.8


@pytest.mark.parametrize("out, answering", [((), ASSISTANT), ((ASSISTANT,), MAIN), ((ASSISTANT, MAIN), FALLBACK)])
def test_the_pace_is_that_of_the_model_really_answering(client, stream, monkeypatch, out, answering):
    """While the assistant's model cools down, drafts are the main model's, and quick."""
    from app.llm import chains

    stream([DRAFTED])
    asked = []

    async def spy(model, source):
        asked.append(model)
        async for text in source:
            yield text

    monkeypatch.setattr("app.api.coding_assistant.at_the_pace_of", spy)
    for model in out:
        chains._cooldowns[model] = 1e12
    _reply(client, PREPARED)
    _reply(client, WANTED)
    _reply(client, REQUEST)  # an answer in words is never held back
    assert asked == [answering] * 2


@pytest.mark.parametrize("body, leave_after", [(PREPARED, 0), (PREPARED, 3), (WANTED, 0), (WANTED, 3)])
def test_leaving_a_reply_with_code_ends_it_at_once(stream, monkeypatch, body, leave_after):
    """While the code is drafted, or would be, and between two pieces."""
    fake = stream([DRAFTED, " ", " "], **({"gate": asyncio.Event()} if leave_after == 0 else {}))
    monkeypatch.undo()  # the real clock
    import app.api.coding_assistant as api

    monkeypatch.setattr(api, "astream_with_fallback", fake)
    start = (30.0, 31.0, 30.5, 0.1) if leave_after == 0 else (0.0, 0.0, 1.0, 0.1)
    monkeypatch.setitem(assistant.PACES, "slow", assistant.Pace(start, (1e6, 1e6), (1, 2), (1, 2), (0.0, 0.0)))
    monkeypatch.setattr(api, "next_model", lambda _first: "slow")

    async def run():
        async def read():
            response = await api.chat_stream(api.CodingAssistantRequest(**body))
            async for _ in response.body_iterator:
                seen.append(1)

        seen = []
        task = asyncio.create_task(read())
        await asyncio.sleep(0.05)
        while len(seen) < leave_after:
            await asyncio.sleep(0.01)
        began = asyncio.get_running_loop().time()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return asyncio.get_running_loop().time() - began

    assert asyncio.run(run()) < 0.5
    assert fake.closed_early is (body is WANTED and leave_after == 0)
