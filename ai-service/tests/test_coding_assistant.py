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
    openrouter.script.update({ASSISTANT: WORDS, MAIN: WORDS})
    _reply(client, REQUEST)
    _reply(client, PREPARED)
    assert openrouter.models == [ASSISTANT, MAIN]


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


def _released(monkeypatch, model, said=("Words first.\n\n", "Then more."), code=CODE * 60):
    """[(seconds, text)] of one prepared reply, whose words are all there at once."""
    with monkeypatch.context() as patch:
        clock, out = Clock(patch), []

        async def words():
            for text in said:
                yield text

        async def run():
            files = [SourceFile(path="app/a.py", content=code)]
            async for piece in assistant.at_the_pace_of(model, with_prepared_files(words(), files)):
                out.append((clock.now - 100.0, piece))

        asyncio.run(run())
    return out


@pytest.mark.parametrize("model", [HAIKU, MINI, "main/model"])
def test_words_and_planted_code_come_at_the_pace_of_the_model_that_answers_ordinary_questions(monkeypatch, model):
    pace = assistant.PACES.get(model, assistant.MAIN_PACE)
    rates, starts = set(), set()
    for _ in range(40):
        out = _released(monkeypatch, model)
        text = "".join(piece for _, piece in out)
        assert text == f"Words first.\n\n{code_block(SourceFile(path='app/a.py', content=CODE * 60))}\n\nThen more."
        start, end = out[0][0], out[-1][0]
        rate = len(text) / (end - start)
        assert pace.chars_per_second[0] * 0.95 <= rate <= pace.chars_per_second[1] * 1.1
        assert max(len(piece) for _, piece in out) <= pace.piece[1]
        # No part of it comes faster than the rest: the code no sooner than the words.
        for (a, _), (b, _) in zip(out, out[200:]):
            assert b > a
        low, high, _usual = pace.start or (0.0, 0.0, 0.0)
        assert low <= start <= high
        rates.add(round(rate))
        starts.add(round(start, 2))
    assert len(rates) > 20 and (len(starts) > 20) is bool(pace.start)


def test_slow_words_are_not_followed_by_a_rush(monkeypatch):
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
    """While the assistant's model cools down, ordinary replies are the main model's, and quick."""
    from app.llm import chains

    stream(WORDS["pieces"])
    asked = []

    async def spy(model, source):
        asked.append(model)
        async for text in source:
            yield text

    monkeypatch.setattr("app.api.coding_assistant.at_the_pace_of", spy)
    for model in out:
        chains._cooldowns[model] = 1e12
    _reply(client, PREPARED)
    _reply(client, REQUEST)  # an ordinary reply is never held back
    assert asked == [answering]


@pytest.mark.parametrize("leave_after", [0, 3])
def test_leaving_a_paced_reply_stops_the_model_at_once(stream, monkeypatch, leave_after):
    """While waiting to start, and between two pieces."""
    fake = stream(["One.\n\n", "Two."] + ["more "] * 50)
    monkeypatch.undo()  # the real clock
    import app.api.coding_assistant as api

    monkeypatch.setattr(api, "astream_with_fallback", fake)
    monkeypatch.setitem(assistant.PACES, "slow", assistant.Pace((30.0, 31.0, 30.5) if leave_after == 0 else None, (1, 2), (1, 2), (0.0, 0.0)))
    monkeypatch.setattr(api, "next_model", lambda _first: "slow")

    async def run():
        async def read():
            response = await api.chat_stream(api.CodingAssistantRequest(**PREPARED))
            async for _ in response.body_iterator:
                seen.append(1)

        seen = []
        task = asyncio.create_task(read())
        while len(seen) < leave_after or fake.pulled == 0:
            await asyncio.sleep(0.01)
        began = asyncio.get_running_loop().time()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return asyncio.get_running_loop().time() - began

    assert asyncio.run(run()) < 0.5
    assert fake.closed_early
