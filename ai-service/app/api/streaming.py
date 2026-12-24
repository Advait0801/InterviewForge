"""Server-sent-event replies, shared by every endpoint that streams a model's output (D-065)."""
import json
import logging
from typing import AsyncIterator, Callable

from fastapi import HTTPException
from fastapi.responses import StreamingResponse

from app.core.observability import current_usage
from app.llm.openrouter import model_error

logger = logging.getLogger(__name__)


class EventStreamResponse(StreamingResponse):
    """A server-sent-event stream. As a `response_class` it also makes the OpenAPI spec
    document the route's 200 under `text/event-stream`."""

    media_type = "text/event-stream"

    # FastAPI reads the documented status from this signature's default.
    def __init__(self, content, status_code: int = 200, **kwargs):
        super().__init__(content, status_code=status_code, **kwargs)
        # No proxy buffering or caching: each event must reach the client when sent.
        self.headers["Cache-Control"] = "no-cache"
        self.headers["X-Accel-Buffering"] = "no"


class IncompleteOutput(Exception):
    """The model stopped before its output was whole. The message says what was missing."""


def llm_error(exc: Exception) -> HTTPException:
    """The response for a failed generation. Its text is for users: what the provider said, or
    what an unreadable answer held, goes to the log."""
    error = model_error(exc)
    if error is None:
        logger.warning(json.dumps({"event": "llm_output_unusable", "error": f"{type(exc).__name__}: {str(exc)[:300]}"}))
        return HTTPException(status_code=503, detail="LLM unavailable: The model's answer couldn't be used. Please try again.")
    if error.kind == "rate_limited":
        return HTTPException(status_code=429, detail=f"LLM rate limited: {error}")
    return HTTPException(status_code=503, detail=f"LLM unavailable: {error}")


def sse(event: dict) -> bytes:
    """One server-sent event. The `event:` field repeats `type`, so a client can use
    either an EventSource-style listener or the JSON discriminator."""
    return f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode()


async def stream_reply(
    source: AsyncIterator[object], *, read: Callable[[object], str], finish: Callable[[], dict]
) -> EventStreamResponse:
    """Run a model's output as a stream of `delta` events closed by `done` or `error`.

    `read` takes each item of `source` and returns the text to send for it, or "". `finish`
    returns the `done` event's result once the source ends, or raises IncompleteOutput.

    The first item is awaited *before* the response starts, so a provider that fails up front
    (and the fallback to the next one) behaves exactly as on a JSON endpoint: a real 429/503,
    not a 200 carrying an error event.

    Backpressure is end to end: uvicorn's `send` waits while the socket is full, so the next
    item isn't pulled from the provider until the client reads. On disconnect Starlette
    cancels this generator; the cancellation reaches the provider's stream and generation
    stops (`llm_stream_cancelled` is logged).
    """
    stream = source.__aiter__()
    try:
        first = await stream.__anext__()
    except StopAsyncIteration:
        raise HTTPException(status_code=503, detail="LLM unavailable: empty response")
    except Exception as exc:
        await stream.aclose()
        raise llm_error(exc)

    async def events():
        sent_chars = 0
        outcome = "cancelled"  # stays so only if the client left mid-stream
        try:
            item = first
            while True:
                text = read(item)
                if text:
                    yield sse({"type": "delta", "text": text})
                    sent_chars += len(text)
                try:
                    item = await stream.__anext__()
                except StopAsyncIteration:
                    break
            outcome = "finished"
        except Exception as exc:
            outcome = "failed"
            error = llm_error(exc)
            yield sse({"type": "error", "status": error.status_code, "detail": error.detail, "usage": current_usage()})
            return
        finally:
            if outcome == "cancelled":
                logger.info(json.dumps({"event": "llm_stream_cancelled", "sent_chars": sent_chars}))
            await stream.aclose()

        # Truncated or malformed output isn't passed on: the backend records what it's given.
        try:
            result = finish()
        except IncompleteOutput as exc:
            detail = f"LLM unavailable: incomplete output ({exc})"
            yield sse({"type": "error", "status": 503, "detail": detail, "usage": current_usage()})
            return
        # Everything this request spent, retrieval's rerank included; the header can't carry
        # it because it left before generation ran (D-067).
        yield sse({"type": "done", "result": result, "usage": current_usage()})

    return EventStreamResponse(events())
