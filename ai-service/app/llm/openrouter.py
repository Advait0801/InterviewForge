"""
The one door to every model: chat, streaming, embeddings and transcription, all through OpenRouter
with one key (D-084). Nothing else in the service builds a model client.

What this layer guarantees:
  - privacy: every request asks for providers that don't store or train on the data (`PRIVACY`);
  - errors: whatever goes wrong becomes a `ModelError`, whose text is safe to show a user. The
    provider's own words go to the log only (they can carry the account's id);
  - cost: the price OpenRouter reports for a call is noted on that call (observability.note_usage);
  - time: nothing here waits for ever. `run_within` bounds the synchronous calls; chains.py bounds
    the asynchronous ones.
"""
from __future__ import annotations

import asyncio
import concurrent.futures
import contextvars
import json
import logging
import threading
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, List, Mapping, Optional, TypeVar

import httpx
import openai
from langchain_core.messages import AIMessageChunk
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langchain_openai import ChatOpenAI

from app.core import config
from app.core.observability import LLMCall, active_call, note_usage

log = logging.getLogger(__name__)
T = TypeVar("T")

# Sent with every request. Checked live on all four endpoints by scripts/verify_openrouter.py.
PRIVACY = {"data_collection": "deny"}

# Waits before connecting again, when no connection could be made.
RECONNECT_SECONDS = (0.5, 1.5)

# What a user may read for each way a call can fail.
_PUBLIC = {
    "account": "AI features are unavailable right now. Please try again later.",
    "rate_limited": "The model is busy. Please try again in a moment.",
    "timeout": "The model took too long to answer. Please try again.",
    "missing_model": "AI features are unavailable right now. Please try again later.",
    "rejected": "The model couldn't process this request.",
    "failed": "The model couldn't answer. Please try again.",
}


class ModelError(RuntimeError):
    """A model call that failed. `str()` is safe to show to a user.

    kind: account (key or credit: no model will answer), rate_limited, timeout, missing_model,
    rejected (the request itself was refused) or failed (anything else on the provider's side).
    """

    def __init__(self, kind: str, *, retry_after: Optional[float] = None, detail: str = "") -> None:
        super().__init__(_PUBLIC[kind])
        self.kind = kind
        self.retry_after = retry_after
        self.detail = detail  # for the log, never for a response


# --- errors ------------------------------------------------------------------------------


def _error_from(code: Any, message: str, metadata: Any = None, headers: Optional[Mapping[str, str]] = None) -> ModelError:
    """An OpenRouter error body, wherever it arrived: an error status, inside a 200, or mid-stream."""
    try:
        status = int(code)
    except (TypeError, ValueError):
        status = 0
    source = str((metadata or {}).get("limit_source") or "") if isinstance(metadata, Mapping) else ""
    retry_after = None
    try:
        retry_after = max(0.0, float((headers or {}).get("retry-after", "")))
    except ValueError:
        pass
    detail = f"{status or code} {source} {message}".replace("  ", " ")[:300]

    def error(kind: str) -> ModelError:
        return ModelError(kind, retry_after=retry_after, detail=detail)

    # A 402 that only means "too much running at once" passes by itself, unlike the others.
    if status == 429 or source in ("openrouter_in_flight_budget", "openrouter_guardrail_rate_limit"):
        return error("rate_limited")
    # A spent limit is a 403 (or 402); so is a blocked prompt, which has no limit_source.
    if status in (401, 402) or source or (status == 403 and "limit exceeded" in message.lower()):
        return error("account")
    if status in (408, 504):
        return error("timeout")
    if status == 404 or (status == 400 and "not a valid model" in message):
        return error("missing_model")
    if status in (400, 413, 422):
        return error("rejected")
    return error("failed")


def raise_error_in(body: Any) -> None:
    """A 200 can still hold an error, alone or beside a partly written choice."""
    if not isinstance(body, Mapping):
        raise ModelError("failed", detail=f"response was {type(body).__name__}, not JSON")
    choices = body.get("choices") or [{}]
    for error in (body.get("error"), choices[0].get("error")):
        if error:
            error = error if isinstance(error, Mapping) else {"message": str(error)}
            raise _error_from(error.get("code"), str(error.get("message", "")), error.get("metadata"))
    if choices[0].get("finish_reason") == "error":
        raise ModelError("failed", detail="the choice ended with an error")


def model_error(exc: BaseException) -> Optional[ModelError]:
    """`exc` as a ModelError, or None if it isn't a model call failing (a bug, unreadable output)."""
    if isinstance(exc, ModelError):
        return exc
    if isinstance(exc, (TimeoutError, concurrent.futures.TimeoutError, openai.APITimeoutError, httpx.TimeoutException)):
        return ModelError("timeout", detail=type(exc).__name__)
    if isinstance(exc, openai.APIError):
        body = exc.body if isinstance(exc.body, Mapping) else {}
        response = getattr(exc, "response", None)
        if isinstance(exc, openai.APIConnectionError):  # its own text never says what went wrong
            return ModelError("failed", detail=f"no connection: {type(exc.__cause__).__name__}: {exc.__cause__}"[:300])
        code = getattr(exc, "status_code", None) or body.get("code")
        return _error_from(code, str(body.get("message") or exc.message), body.get("metadata"), getattr(response, "headers", None))
    if isinstance(exc, (httpx.HTTPError, json.JSONDecodeError)):
        return ModelError("failed", detail=type(exc).__name__)
    return None


_ACCOUNT_HINT = "check OPENROUTER_API_KEY, the key's limit and the credit at https://openrouter.ai/settings/keys"


def report(error: ModelError, *, chain: str, model: str, then: str = "") -> None:
    """One log line per failed call. An account problem stops every AI feature, so it's an error."""
    line = {"event": "model_account_problem" if error.kind == "account" else "model_call_failed",
            "chain": chain, "model": model, "reason": error.kind, "detail": error.detail}
    if error.kind == "account":
        log.error(json.dumps({**line, "fix": _ACCOUNT_HINT}))
    else:
        log.warning(json.dumps({**line, **({"then": then} if then else {})}))


def require_key() -> str:
    if not config.OPENROUTER_API_KEY:
        raise ModelError("account", detail="OPENROUTER_API_KEY is not set")
    return config.OPENROUTER_API_KEY


def _never_connected(exc: BaseException) -> bool:
    """No request left, so nothing was billed and asking again is safe."""
    return isinstance(exc, openai.APIConnectionError) and isinstance(exc.__cause__, httpx.ConnectError)


async def _connecting(send: Callable[[], Awaitable[T]]) -> T:
    """`send()`, tried again only when the connection itself failed: the fallback model is behind
    the same address, so a network blip would otherwise fail both."""
    for wait in RECONNECT_SECONDS:
        try:
            return await send()
        except openai.APIConnectionError as exc:
            if not _never_connected(exc):
                raise
            await asyncio.sleep(wait)
    return await send()


# --- chat --------------------------------------------------------------------------------


class OpenRouterChat(ChatOpenAI):
    """The pinned client, plus what it drops: the reported cost, and errors inside a 200."""

    def _create_chat_result(self, response: Any, generation_info: Optional[Dict] = None) -> ChatResult:
        body = response if isinstance(response, (dict, str)) else response.model_dump()
        if isinstance(body, dict):
            note_usage(active_call(), body.get("usage"), served_by=body.get("provider"))
        raise_error_in(body)
        choices = body.get("choices") or [{}]
        if not str((choices[0].get("message") or {}).get("content") or "").strip():
            raise ModelError("failed", detail=f"empty answer, finish_reason {choices[0].get('finish_reason')}")
        return super()._create_chat_result(body, generation_info)

    async def _agenerate(self, *args: Any, **kwargs: Any) -> ChatResult:
        ask = super()._agenerate
        return await _connecting(lambda: ask(*args, **kwargs))

    async def _astream(self, messages: List[Any], stop: Optional[List[str]] = None, run_manager: Any = None,
                       **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
        # Found once, here: later pieces may be read from another task (Starlette's).
        call = active_call()
        payload = self._get_request_payload(messages, stop=stop, **{**kwargs, "stream": True})
        wrote = False
        async with await _connecting(lambda: self.async_client.create(**payload)) as response:
            async for chunk in response:
                body = chunk.model_dump()
                # The last chunk carries the usage beside an empty choice.
                note_usage(call, body.get("usage"), served_by=body.get("provider"))
                raise_error_in(body)
                text = ((body.get("choices") or [{}])[0].get("delta") or {}).get("content")
                if not text:
                    continue
                wrote = wrote or bool(text.strip())
                piece = ChatGenerationChunk(message=AIMessageChunk(content=text))
                if run_manager:
                    await run_manager.on_llm_new_token(text, chunk=piece)
                yield piece
        # Also what a 200 that isn't an event stream at all looks like from here.
        if not wrote:
            raise ModelError("failed", detail="empty answer")


def chat_model(model: str, temperature: Optional[float] = None) -> OpenRouterChat:
    """`temperature` None keeps the client's default (0.7), which every prompt was tuned at."""
    extra: Dict[str, Any] = {"provider": PRIVACY}
    if config.LLM_REASONING_EFFORT:
        # Pinned to the effort these models already default to: another default would change
        # cost and speed. Models without reasoning ignore it.
        extra["reasoning"] = {"effort": config.LLM_REASONING_EFFORT}
    return OpenRouterChat(
        model=model,
        api_key=require_key(),
        base_url=config.OPENROUTER_BASE_URL,
        timeout=config.LLM_TIMEOUT_SECONDS,
        max_retries=0,  # the fallback model is the retry (and see _connecting)
        extra_body=extra,
        **({} if temperature is None else {"temperature": temperature}),
    )


# --- everything synchronous --------------------------------------------------------------


def run_within(seconds: float, fn: Callable[[], T]) -> T:
    """`fn()`, given up on after `seconds`. An HTTP client's own timeout restarts with every byte,
    and OpenRouter sends padding while it waits, so it can't bound a call by itself.

    An abandoned call ends in its own thread; daemon, so it never holds up a shutdown."""
    done: concurrent.futures.Future = concurrent.futures.Future()
    context = contextvars.copy_context()  # the request's usage counter must see this call

    def work() -> None:
        try:
            done.set_result(context.run(fn))
        except BaseException as exc:  # noqa: BLE001 - handed to the waiting caller
            done.set_exception(exc)

    threading.Thread(target=work, name="model-call", daemon=True).start()
    return done.result(timeout=seconds)


def post(path: str, body: Dict[str, Any], *, timeout: float, call: LLMCall) -> Dict[str, Any]:
    """One JSON request to an endpoint without a chat model behind it, bounded and accounted for."""

    def send() -> Dict[str, Any]:
        # `retries` here means failed connections only, like _connecting.
        http = httpx.Client(transport=httpx.HTTPTransport(retries=len(RECONNECT_SECONDS)), timeout=timeout)
        client = openai.OpenAI(api_key=require_key(), base_url=config.OPENROUTER_BASE_URL, max_retries=0, http_client=http)
        with client:
            return client.post(path, cast_to=object, body={**body, "provider": PRIVACY})  # type: ignore[return-value]

    try:
        result = run_within(timeout, send)
        raise_error_in(result)
    except Exception as exc:
        error = model_error(exc)
        if error is None or error is exc:
            raise
        raise error from exc
    note_usage(call, result.get("usage"), served_by=result.get("provider"))
    return result

