import json
import logging

from fastapi import FastAPI, Request
from datetime import datetime, timezone
from dotenv import load_dotenv
from app.api.rag import router as rag_router
from app.api.interview import router as interview_router
from app.api.speech import router as speech_router
from app.api.system_design import router as system_design_router
from app.api.code_review import router as code_review_router
from app.api.coding_assistant import router as coding_assistant_router
from app.api.coding_round import router as coding_round_router
from app.api.recommendations import router as recommendations_router
from app.api.resume import router as resume_router
from app.core import config

load_dotenv()

app = FastAPI(title="InterviewForge AI Service", version="1.0.0")

if not config.OPENROUTER_API_KEY:
    # Not fatal: /health, tests and CI run without it. Every AI feature answers 503.
    logging.getLogger(__name__).error("OPENROUTER_API_KEY is not set: every AI feature will answer 503 until it is.")


def _openapi():
    """FastAPI's spec, minus the `"type": "string"` it puts beside the `$ref` of a
    non-JSON response. For the event streams that claims the body is a string *and* an
    event object; the `$ref` (the shape of each event's data) is the true part."""
    if app.openapi_schema is None:
        from fastapi.openapi.utils import get_openapi

        schema = get_openapi(
            title=app.title, version=app.version, openapi_version=app.openapi_version, routes=app.routes
        )
        for item in schema.get("paths", {}).values():
            for operation in item.values():
                for response in operation.get("responses", {}).values():
                    stream = response.get("content", {}).get("text/event-stream", {}).get("schema", {})
                    if "$ref" in stream:
                        stream.pop("type", None)
        app.openapi_schema = schema
    return app.openapi_schema


app.openapi = _openapi


@app.middleware("http")
async def correlation_middleware(request: Request, call_next):
    """Adopt the backend's request id so logs from both services can be joined."""
    from app.core.observability import (
        CORRELATION_HEADER,
        USAGE_HEADER,
        current_usage,
        set_correlation_id,
        start_request_usage,
    )

    incoming = request.headers.get(CORRELATION_HEADER)
    set_correlation_id(incoming)
    start_request_usage()
    response = await call_next(request)
    if incoming:
        response.headers[CORRELATION_HEADER] = incoming
    # Complete for JSON responses. A stream's headers leave before its generation runs, so
    # streams report their total in the `done` event instead (D-067).
    response.headers[USAGE_HEADER] = json.dumps(current_usage())
    return response


@app.get("/metrics/llm")
def llm_metrics():
    """Token, latency and estimated-cost totals for this process.

    In-memory by design: a restart resets them, and a multi-instance deployment
    would need a real metrics backend. Enough to answer "what does one interview
    cost" without adding infrastructure.
    """
    from app.core.observability import snapshot
    from app.rag.cache import cache
    from app.resume import store as resume_store

    # Surfaced here rather than in a separate endpoint so a resume isolation
    # failure shows up on the dashboard that is already being watched. Must
    # be 0; anything else is a data-leak incident, not a metric.
    return {
        **snapshot(),
        "resumeIsolationViolations": resume_store.ISOLATION_VIOLATIONS,
        # Phase 11: hits here are reranker calls and embeddings that never happened.
        "retrievalCache": cache.snapshot(),
    }


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "ai-service",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/")
def root():
    return {"message": "InterviewForge AI Service"}


app.include_router(rag_router)
app.include_router(interview_router)
app.include_router(speech_router)
app.include_router(system_design_router)
app.include_router(code_review_router)
app.include_router(coding_assistant_router)
app.include_router(coding_round_router)
app.include_router(recommendations_router)
app.include_router(resume_router)
