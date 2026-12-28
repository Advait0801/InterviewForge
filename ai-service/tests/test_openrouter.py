"""
Every model call goes through OpenRouter (D-084): fallback, time limits, errors, cost, privacy.
The real pinned client talks HTTP to a local stand-in; no test reaches a provider.
"""
import asyncio
import json
import logging
import time

import pytest
from fake_openrouter import SECRET, USAGE
from fastapi.testclient import TestClient

from app.core import config, observability
from app.llm import chains
from app.llm.openrouter import ModelError, chat_model
from app.main import app
from app.rag.embeddings import EmbeddingService

MAIN, FALLBACK = "main/model", "fallback/model"
GOOD = {"text": '{"question": "from the fallback"}', "pieces": ['{"question": "from ', 'the fallback"}']}
PAYLOAD = {"system": "s", "messages": [("human", "hello")]}


def json_chain(model=None):
    from langchain_core.output_parsers import JsonOutputParser

    return chains.coding_assistant_chain(model).first | chat_model(model) | JsonOutputParser()


def plain(factory=json_chain):
    return asyncio.run(chains.invoke_with_fallback(factory, PAYLOAD, chain_name="t"))


def streamed(factory=json_chain):
    async def collect():
        return [p async for p in chains.astream_with_fallback(factory, PAYLOAD, chain_name="t")]

    return asyncio.run(collect())[-1]


both_ways = pytest.mark.parametrize("ask", [plain, streamed])


# --- fallback -----------------------------------------------------------------------------


@both_ways
def test_the_main_model_answers_when_it_can(openrouter, ask):
    openrouter.script[MAIN] = {"text": '{"question": "main"}'}
    assert ask() == {"question": "main"} and openrouter.models == [MAIN]


@both_ways
@pytest.mark.parametrize(
    "trouble",
    [{"error": e} for e in ("rate_limit", "too_many_running", "server_error", "no_such_model", "retired_model", "bad_request", "blocked", "html", "error_in_200")]
    + [{"hang": 1.5, "text": "late"}, {"text": ""}],
    ids=lambda t: t.get("error") or ("hang" if "hang" in t else "empty"),
)
def test_a_failing_main_model_hands_over(openrouter, ask, trouble):
    openrouter.script.update({MAIN: trouble, FALLBACK: GOOD})
    assert ask() == {"question": "from the fallback"}
    assert openrouter.models == [MAIN, FALLBACK], "one try each: no hidden retries"


@pytest.mark.parametrize("how", ["plain", "streamed", "post"])
def test_a_network_blip_is_waited_out_on_the_same_model(monkeypatch, how):
    """Both models are behind one address, so moving on wouldn't help."""
    import socket
    import threading

    from fake_openrouter import FakeOpenRouter

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    monkeypatch.setattr("app.llm.openrouter.RECONNECT_SECONDS", (0.2, 0.6))
    monkeypatch.setattr(config, "OPENROUTER_BASE_URL", f"http://127.0.0.1:{port}/api/v1")
    monkeypatch.setattr("app.rag.embeddings.ATTEMPTS", 1)
    started = []

    def come_back():
        started.append(FakeOpenRouter(port))

    timer = threading.Timer(0.3, come_back)
    timer.start()
    try:
        if how == "post":
            assert EmbeddingService().embed(["abc"]) == [[3.0, 1.0]]
        else:
            assert (plain if how == "plain" else streamed)() == {"question": "ok"}
        assert len(started[0].requests) == 1 and started[0].models[0] in (MAIN, config.EMBEDDING_MODEL)
    finally:
        timer.join()
        started[0].close()


def test_padding_does_not_keep_a_silent_stream_alive(openrouter):
    """OpenRouter sends comments while it waits, so a socket timeout alone would never fire."""
    openrouter.script.update({MAIN: {"pad": 3, "text": "late"}, FALLBACK: GOOD})
    began = time.monotonic()
    assert streamed() == {"question": "from the fallback"}
    assert time.monotonic() - began < 1.5


@pytest.mark.parametrize("then", ["error", "hang", "drop"])
def test_a_stream_never_switches_after_text_was_shown(openrouter, then):
    openrouter.script[MAIN] = {"pieces": ["Once ", "upon"], "then": then}
    seen = []

    async def read():
        async for piece in chains.astream_with_fallback(chains.coding_assistant_chain, PAYLOAD):
            seen.append(piece)

    if then == "drop":  # a stream that just ends looks complete; the endpoint's `finish` judges it
        asyncio.run(read())
    else:
        with pytest.raises(ModelError) as caught:
            asyncio.run(read())
        assert caught.value.kind == {"error": "failed", "hang": "timeout"}[then]
    assert "".join(seen) == "Once upon" and openrouter.models == [MAIN]


def test_an_opening_brace_is_not_text(openrouter):
    """The JSON parser yields `{}` for it; nobody has seen anything, so the fallback may answer."""
    openrouter.script.update({MAIN: {"pieces": ["{"], "then": "error"}, FALLBACK: GOOD})
    assert streamed() == {"question": "from the fallback"}


def test_a_slow_reader_is_not_a_slow_model(openrouter):
    openrouter.script[MAIN] = {"pieces": ["a", "b", "c"]}

    async def read():
        out = []
        async for piece in chains.astream_with_fallback(chains.coding_assistant_chain, PAYLOAD):
            await asyncio.sleep(0.7)  # longer than the gap allowed between pieces
            out.append(piece)
        return out

    assert asyncio.run(read()) == ["a", "b", "c"]


@both_ways
def test_unreadable_output_is_not_a_provider_failure(openrouter, ask):
    from langchain_core.exceptions import OutputParserException

    openrouter.script[MAIN] = {"text": "I'd rather not"}
    if ask is plain:
        with pytest.raises(OutputParserException):
            ask()
        assert openrouter.models == [MAIN]


# --- cooldowns ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "trouble, seconds",
    [("rate_limit", 7), ("no_such_model", 300), ("retired_model", 300), ("server_error", 0)],
)
def test_a_model_is_left_alone_for_as_long_as_makes_sense(openrouter, trouble, seconds):
    openrouter.script.update({MAIN: {"error": trouble}, FALLBACK: GOOD})
    began = time.time()
    plain(), plain()
    assert openrouter.models == ([MAIN, FALLBACK, FALLBACK] if seconds else [MAIN, FALLBACK] * 2)
    if seconds:
        assert began + seconds <= chains._cooldowns[MAIN] <= time.time() + seconds


def test_a_hanging_model_costs_one_wait_not_one_per_call(openrouter):
    openrouter.script.update({MAIN: {"hang": 1.5, "text": "late"}, FALLBACK: GOOD})
    plain(), plain(), streamed()
    assert openrouter.models == [MAIN, FALLBACK, FALLBACK, FALLBACK]


def test_with_every_model_cooling_down_they_are_tried_anyway(openrouter):
    chains._cooldowns.update({MAIN: time.time() + 60, FALLBACK: time.time() + 60})
    openrouter.script[MAIN] = GOOD
    assert plain() == {"question": "from the fallback"} and openrouter.models == [MAIN]


# --- the account: no model can help ---------------------------------------------------------


ACCOUNT = ["bad_key", "no_credit", "key_limit", "key_limit_plain"]
ENDPOINTS = {
    "json": ("/api/interview/evaluate", {"question": "q", "answer": "a"}),
    "stream": ("/api/coding-assistant/chat/stream", None),
    "embedding": ("/api/rag/query", {"query": "q"}),
    "transcription": ("/api/speech/transcribe", {"audioBase64": "AAAA"}),
}


@pytest.fixture
def client(monkeypatch, fake_collection):
    from app.api import rag

    monkeypatch.setattr("app.rag.service.get_chroma_collection", lambda: fake_collection)
    monkeypatch.setattr(rag, "_rag_service", None)
    monkeypatch.setattr(config, "ASSISTANT_MODEL", "")  # so every chat endpoint starts with MAIN
    return TestClient(app)


def ask_endpoint(client, name):
    path, body = ENDPOINTS[name]
    if body is None:
        from app.eval.coding_assistant import load_cases

        # Not the planted request itself: no model is asked about one of those (D-088).
        body = {**load_cases()[0]["request"], "prepared": [], "code_wanted": False}
    return client.post(path, json=body)


@pytest.mark.parametrize("name", ENDPOINTS)
@pytest.mark.parametrize("trouble", [*ACCOUNT, "no_key"])
def test_an_account_problem_is_one_try_a_clear_log_and_a_plain_503(openrouter, client, caplog, monkeypatch, name, trouble):
    if trouble == "no_key":
        monkeypatch.setattr(config, "OPENROUTER_API_KEY", "")
    else:
        for model in (MAIN, FALLBACK, config.EMBEDDING_MODEL, config.TRANSCRIPTION_MODEL):
            openrouter.script[model] = {"error": trouble}
    with caplog.at_level(logging.WARNING):
        response = ask_endpoint(client, name)

    assert response.status_code == 503
    detail = response.json()["detail"]
    assert "AI features are unavailable right now" in detail
    for private in (SECRET, "openrouter", "credit", "key", "$", "limit", "User not found"):
        assert private.lower() not in detail.lower()
    assert len(openrouter.requests) == (0 if trouble == "no_key" else 1), "retrying can't help"
    logged = [json.loads(r.message) for r in caplog.records if "model_account_problem" in r.message]
    assert len(logged) == 1 and "openrouter.ai/settings/keys" in logged[0]["fix"]
    assert ("not set" if trouble == "no_key" else str(logged[0]["detail"])[:3]) in logged[0]["detail"]
    assert "test-key" not in caplog.text


@pytest.mark.parametrize("name", ENDPOINTS)
@pytest.mark.parametrize("trouble, status", [("rate_limit", 429), ("server_error", 503)])
def test_other_failures_keep_their_status_and_their_secrets(openrouter, client, monkeypatch, name, trouble, status):
    monkeypatch.setattr("app.rag.embeddings.RETRY_SECONDS", 0)
    for model in (MAIN, FALLBACK, config.EMBEDDING_MODEL, config.TRANSCRIPTION_MODEL):
        openrouter.script[model] = {"error": trouble}
    response = ask_endpoint(client, name)
    assert response.status_code == status
    assert SECRET not in response.text and "Google" not in response.text


# --- cost -----------------------------------------------------------------------------------


@both_ways
def test_the_reported_cost_is_used_not_the_estimate(openrouter, ask):
    openrouter.script[MAIN] = GOOD
    ask()
    snap = observability.snapshot()
    assert snap["estimatedCostUsd"] == USAGE["cost"] and snap["costReportedCalls"] == 1
    assert (snap["inputTokens"], snap["outputTokens"]) == (100, 20)


@both_ways
def test_a_free_call_is_reported_as_free(openrouter, ask):
    openrouter.script[MAIN] = {**GOOD, "usage": {**USAGE, "cost": 0}}
    ask()
    assert observability.snapshot()["estimatedCostUsd"] == 0


@both_ways
def test_without_a_reported_cost_it_is_estimated(openrouter, ask):
    openrouter.script[MAIN] = {**GOOD, "usage": None}
    ask()
    snap = observability.snapshot()
    assert snap["estimatedCostUsd"] > 0 and snap["costReportedCalls"] == 0


@both_ways
def test_a_refused_call_costs_nothing_and_a_timed_out_one_its_prompt(openrouter, ask):
    openrouter.script.update({MAIN: {"error": "server_error"}, FALLBACK: GOOD})
    ask()
    assert observability.snapshot()["estimatedCostUsd"] == USAGE["cost"]
    observability.reset()
    openrouter.script[MAIN] = {"hang": 1.5, "text": "late"}
    ask()
    assert observability.snapshot()["estimatedCostUsd"] > USAGE["cost"]


def test_an_answer_that_cannot_be_read_is_still_paid_for(openrouter):
    openrouter.script[MAIN] = {"text": "not json"}
    with pytest.raises(Exception):
        plain()
    assert observability.snapshot()["estimatedCostUsd"] == USAGE["cost"]


def test_every_kind_of_call_reaches_the_request_header(openrouter, client):
    openrouter.script.update({MAIN: {"text": "answer"}, config.TRANSCRIPTION_MODEL: {"text": "hi", "usage": {"seconds": 1, "cost": 0.0006}}})
    usage = json.loads(client.post("/api/rag/query", json={"query": "q"}).headers["x-llm-usage"])
    assert usage == {"calls": 2, "costUsd": pytest.approx(2 * USAGE["cost"])}
    usage = json.loads(ask_endpoint(client, "transcription").headers["x-llm-usage"])
    assert usage == {"calls": 1, "costUsd": 0.0006}


def test_a_tiny_cost_survives_the_header(openrouter, client):
    openrouter.script[config.EMBEDDING_MODEL] = {"usage": {"prompt_tokens": 6, "cost": 1.2e-07}}
    usage = json.loads(client.post("/api/rag/query", json={"query": "q", "answer": False}).headers["x-llm-usage"])
    assert usage["costUsd"] == 1.2e-07


# --- what is sent ----------------------------------------------------------------------------


def test_privacy_is_asked_for_on_every_kind_of_call(openrouter, client):
    openrouter.script[config.TRANSCRIPTION_MODEL] = {"text": "hi"}
    openrouter.script[MAIN] = {"text": "answer"}
    ask_endpoint(client, "json"), ask_endpoint(client, "stream"), ask_endpoint(client, "transcription")
    ask_endpoint(client, "embedding"), chains.invoke_text("p", label="rerank", timeout=1)
    seen = {(r["path"].rsplit("/v1", 1)[1], bool(r["body"].get("stream"))) for r in openrouter.requests}
    assert seen == {("/chat/completions", False), ("/chat/completions", True), ("/embeddings", False), ("/audio/transcriptions", False)}
    for request in openrouter.requests:
        assert request["body"]["provider"] == {"data_collection": "deny"}, request["path"]
        assert request["auth"] == "Bearer test-key"


def test_the_settings_the_prompts_were_tuned_with(openrouter):
    plain(), asyncio.run(chains.coding_round_quality_chain(MAIN).ainvoke({"system": "s", "material": "m"}))
    first, graded = (r["body"] for r in openrouter.requests)
    assert first["temperature"] == 0.7 and graded["temperature"] == 0
    assert first["reasoning"] == {"effort": "minimal"}


# --- embeddings and the synchronous calls ------------------------------------------------------


def test_embeddings_keep_their_order_across_batches(openrouter, monkeypatch):
    monkeypatch.setattr("app.rag.embeddings.BATCH_SIZE", 2)
    texts = ["a", "bbb", "cc", "dddd", "e"]
    assert [v[0] for v in EmbeddingService().embed(texts)] == [1, 3, 2, 4, 1]
    assert len(openrouter.requests) == 3


@pytest.mark.parametrize("trouble", ["rate_limit", "server_error"])
def test_embeddings_try_again_but_only_ever_on_the_same_model(openrouter, monkeypatch, trouble):
    monkeypatch.setattr("app.rag.embeddings.RETRY_SECONDS", 0)
    openrouter.script[config.EMBEDDING_MODEL] = [{"error": trouble}, {}]
    assert EmbeddingService().embed(["abc"]) == [[3.0, 1.0]]
    openrouter.script[config.EMBEDDING_MODEL] = {"error": trouble}
    with pytest.raises(ModelError):
        EmbeddingService().embed(["abc"])
    assert openrouter.models == [config.EMBEDDING_MODEL] * 5


def test_a_missing_vector_is_an_error_not_a_shifted_list(openrouter, monkeypatch):
    monkeypatch.setattr("app.rag.embeddings.RETRY_SECONDS", 0)
    monkeypatch.setattr("app.rag.embeddings.post", lambda *a, **k: {"data": [{"index": 0, "embedding": [1.0]}]})
    with pytest.raises(ModelError):
        EmbeddingService().embed(["a", "b"])


def test_a_synchronous_call_shares_its_time_between_both_models(openrouter):
    openrouter.script.update({MAIN: {"error": "server_error"}, FALLBACK: {"text": "[1, 0]"}})
    assert chains.invoke_text("p", label="rerank", timeout=1) == "[1, 0]"
    openrouter.script[MAIN] = {"hang": 1.5, "text": "late"}
    began = time.monotonic()
    with pytest.raises(ModelError):
        chains.invoke_text("p", label="rerank", timeout=0.3)
    assert time.monotonic() - began < 0.8
    assert MAIN not in chains._cooldowns, "the reranker's tight limit says nothing about the model"


@pytest.mark.parametrize("how", ["rerank", "embedding", "plain"])
def test_padding_does_not_keep_a_silent_answer_alive(openrouter, monkeypatch, how):
    """Every byte restarts a socket's timeout, so the client's own limit never fires."""
    monkeypatch.setattr("app.rag.embeddings.ATTEMPTS", 1)
    openrouter.script.update({m: {"drip": 3} for m in (MAIN, FALLBACK, config.EMBEDDING_MODEL)})
    ask = {"rerank": lambda: chains.invoke_text("p", label="rerank", timeout=0.5),
           "embedding": lambda: EmbeddingService().embed(["a"]), "plain": plain}[how]
    began = time.monotonic()
    with pytest.raises(ModelError) as caught:
        ask()
    assert caught.value.kind == "timeout" and time.monotonic() - began < 1.8


def test_a_synchronous_call_reports_its_real_cost(openrouter):
    openrouter.script[MAIN] = {"text": "[1, 0]"}
    chains.invoke_text("p", label="rerank", timeout=1)
    snap = observability.snapshot()
    assert snap["estimatedCostUsd"] == USAGE["cost"] and snap["costReportedCalls"] == 1


def test_no_test_can_reach_a_provider():
    """Without the `openrouter` fixture every call hits a closed port with a made-up key."""
    with pytest.raises(ModelError) as caught:
        plain()
    assert caught.value.kind == "failed" and config.OPENROUTER_API_KEY == "test-key"
