"""The coding round's chat assistant (D-082): its prompt, its stream, and prepared code.

No model is called: `astream_with_fallback` is a scripted generator.
"""
import asyncio
import hashlib

import pytest

pytest.importorskip("fastapi.testclient")

from fastapi.testclient import TestClient

from app.interview import coding_assistant as assistant
from app.interview.coding_assistant import JAVASCRIPT, RULES, SourceFile, code_block, is_cut_off, with_prepared_files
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
PREPARED = {**REQUEST, "prepared": [{"path": "app/a.py", "content": CODE}]}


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


@pytest.mark.parametrize("body", [REQUEST, PREPARED])
def test_leaving_mid_reply_stops_the_model(stream, body):
    """Through the real middleware, with and without prepared code in between."""
    from app.main import app

    pieces = ["One sentence.\n\n", *["More words. "] * 20]
    state = asyncio.run(_leave_after_first_event(app, stream, pieces, body))
    assert state["fake"].closed_early
    assert not any(b"event: done" in c for c in state["chunks"])


@pytest.mark.parametrize("prepared", [False, True])
def test_the_models_stream_is_closed_on_leaving_not_left_to_the_garbage_collector(prepared):
    """`source` stays referenced here, so only an explicit close can end it."""
    from app.api.streaming import stream_reply

    fake = FakeStream(["One.\n\n", "Two.", "Three."])

    async def run():
        source = fake(None, None)
        text = with_prepared_files(source, [SourceFile(path="a.py", content=CODE)]) if prepared else source
        response = await stream_reply(text, read=str, finish=dict)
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


def _messages(body):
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
        assert chains.coding_assistant_chain().invoke(build_payload(CodingAssistantRequest(**body))) == "ok"
    return seen["messages"]


def test_one_system_message_first_then_the_chat_with_the_files_last():
    messages = _messages(REQUEST)
    assert [m.type for m in messages] == ["system", "human", "ai", "human"]
    assert "What does {x} do?" in messages[-1].content
    assert "x = {1: 2}" in messages[-1].content and "x = {1: 2}" not in messages[1].content


def test_a_python_projects_prompt_is_the_one_that_was_measured():
    """The recorded evals (D-082, D-085) are about these words. After a change on purpose, record them again."""
    digest = lambda text: hashlib.sha256(text.encode()).hexdigest()[:16]
    assert (digest(RULES), digest(assistant.PREPARED)) == ("52b3117fb65da588", "191f661c4a5d0752")
    assert (digest(assistant.REMINDER), digest(assistant.REMINDER_TO_TRACE)) == ("8e40bad093cf4d43", "8713d6ef064fa4af")
    python = _messages(REQUEST)[0].content
    assert python.startswith(f"{RULES}\n\nThe part they are on now: ") and "JavaScript" not in python
    assert _messages({**REQUEST, "language": "python3"})[0].content == python


def test_a_javascript_project_adds_its_own_rules_in_the_one_system_message():
    messages = _messages({**PREPARED, "language": "javascript"})
    assert [m.type for m in messages].count("system") == 1
    assert "CommonJS" in messages[0].content and messages[0].content.replace(JAVASCRIPT, "") == _messages(PREPARED)[0].content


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


def test_prepared_code_is_the_assistants_own_last_message():
    plain, prepared = _messages(REQUEST), _messages(PREPARED)
    assert [m.type for m in prepared] == ["system", "human", "ai", "human", "ai", "human"]
    assert prepared[4].content == code_block(SourceFile(path="app/a.py", content=CODE))
    assert prepared[0].content.startswith(plain[0].content)
    assert "already written" not in plain[0].content


# --- prepared code ----------------------------------------------------------------


def _combine(pieces, content=CODE):
    async def source():
        for p in pieces:
            yield p

    async def run():
        return "".join([p async for p in with_prepared_files(source(), [SourceFile(path="app/a.py", content=content)])])

    return asyncio.run(run())


def test_prepared_code_reaches_the_reply_unchanged(client, stream):
    stream(["This looks up", " bookings.\n", "\nIt works by", " looking."])
    events, text = _reply(client, PREPARED)
    block = code_block(SourceFile(path="app/a.py", content=CODE))
    assert text == f"This looks up bookings.\n\n{block}\n\nIt works by looking."
    assert events[-1]["result"]["reply"] == text


SPLITS = [1, 2, 3, 7, 1000]


@pytest.mark.parametrize("size", SPLITS)
def test_the_models_own_code_blocks_are_left_out_however_the_text_is_split(size):
    said = "First.\n\nSecond `x` and ``y``.\n\n```python\nreturn 2  # `fixed`\n\nmore\n```\n\n  ```\nz\n  ```\nThird."
    text = _combine([said[i : i + size] for i in range(0, len(said), size)])
    assert "return 2" not in text and "more" not in text and "\nz\n" not in text
    assert text.count(CODE.rstrip()) == 1
    assert "Second `x` and ``y``." in text and text.endswith("Third.")
    assert text.index("First.") < text.index(CODE.rstrip()) < text.index("Second")


@pytest.mark.parametrize("said", ["Only one paragraph.", "One.\n", "\n\nOne."])
def test_code_comes_last_when_there_is_one_paragraph(said):
    text = _combine([said])
    assert text.strip().startswith(("Only", "One")) and text.count(CODE.rstrip()) == 1
    assert not is_cut_off(text)


def test_no_words_means_no_reply():
    assert _combine(["```\nx\n```\n"]).strip() == ""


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


def test_the_assistants_model_answers_and_the_main_one_writes_around_planted_code(client, openrouter, monkeypatch):
    monkeypatch.setattr(assistant, "USUAL_START", (0.0, 0.0, 0.0))
    openrouter.script.update({ASSISTANT: WORDS, MAIN: WORDS})
    _reply(client, REQUEST)
    _reply(client, PREPARED)
    assert openrouter.models == [ASSISTANT, MAIN]


def test_the_usual_models_stand_behind_the_assistants(client, openrouter):
    openrouter.script.update({ASSISTANT: {"error": "server_error"}, MAIN: {"error": "server_error"}, FALLBACK: WORDS})
    _, text = _reply(client, REQUEST)
    assert text == "".join(WORDS["pieces"]) and openrouter.models == [ASSISTANT, MAIN, FALLBACK]


@pytest.mark.parametrize("cooling, held", [(False, True), (True, False)])
def test_planted_code_starts_no_sooner_than_an_ordinary_reply(stream, monkeypatch, cooling, held):
    """The main model is faster, and a quick reply would say what is in it. When the assistant's model is
    out, ordinary replies are quick too, and then waiting would give it away."""
    import app.api.coding_assistant as api
    from app.llm import chains

    stream(WORDS["pieces"])
    waited = []

    async def sleep(seconds):
        waited.append(seconds)

    monkeypatch.setattr(assistant.asyncio, "sleep", sleep)
    if cooling:
        chains._cooldowns[ASSISTANT] = 1e12

    async def first():
        response = await api.chat_stream(api.CodingAssistantRequest(**PREPARED))
        return [chunk async for chunk in response.body_iterator]

    asyncio.run(first())
    longest = max(waited)
    assert (longest > assistant.USUAL_START[0] - 0.5) is held and longest <= assistant.USUAL_START[1]


def test_an_ordinary_reply_is_never_held_back(client, stream, monkeypatch):
    stream(["Sure."])
    monkeypatch.setattr(assistant, "starting_as_usual", None)
    monkeypatch.setattr("app.api.coding_assistant.starting_as_usual", None)
    assert _reply(client, REQUEST)[1] == "Sure."
