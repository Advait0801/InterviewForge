"""
Request correlation and LLM cost/latency accounting.

Two things this makes answerable that were not before:
  "which ai-service log lines belong to the interview that just failed?"
  "what does one mock interview actually cost?"

The correlation id arrives from the backend as `x-request-id` and is stored in a
ContextVar, so it is available deep inside a chain without threading it through
every signature.
"""
from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import os
import time
from dataclasses import dataclass, field
from typing import Any, Dict, Optional

log = logging.getLogger("observability")

CORRELATION_HEADER = "x-request-id"
_correlation_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "correlation_id", default=None
)


# Model calls made while serving the current request (D-067), embeddings and transcription
# included (D-084). Set by the HTTP middleware
# and reported in the `x-llm-usage` header (and a stream's `done` event), so the backend can
# charge each call to the interview that caused it.
USAGE_HEADER = "x-llm-usage"
_request_usage: contextvars.ContextVar[Optional[Dict[str, Any]]] = contextvars.ContextVar(
    "request_usage", default=None
)


def start_request_usage() -> Dict[str, Any]:
    usage: Dict[str, Any] = {"calls": 0, "costUsd": 0.0}
    _request_usage.set(usage)
    return usage


def current_usage() -> Dict[str, Any]:
    usage = _request_usage.get() or {"calls": 0, "costUsd": 0.0}
    return {"calls": usage["calls"], "costUsd": round(usage["costUsd"], 9)}


def set_correlation_id(value: Optional[str]) -> None:
    _correlation_id.set(value)


def get_correlation_id() -> Optional[str]:
    return _correlation_id.get()


# USD per 1M tokens, from openrouter.ai/api/v1/models on 2026-12-24. Only for calls whose real
# cost never arrived: a stream the client left, or a call that timed out.
PRICING: Dict[str, Dict[str, float]] = {
    "google/gemini-3.1-flash-lite": {"input": 0.25, "output": 1.50},
    "google/gemini-3.1-flash-lite-preview": {"input": 0.25, "output": 1.50},
    "anthropic/claude-haiku-5.5": {"input": 0.10, "output": 0.50},
    "openai/gpt-4o-mini": {"input": 0.15, "output": 0.60},
    "openai/gpt-4o": {"input": 2.50, "output": 10.00},
    "openai/text-embedding-3-small": {"input": 0.02, "output": 0.0},
}
DEFAULT_PRICE = {"input": 0.30, "output": 2.50}


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    price = PRICING.get(model, DEFAULT_PRICE)
    return (input_tokens * price["input"] + output_tokens * price["output"]) / 1_000_000


@dataclass
class LLMCall:
    model: str
    chain: str
    duration_ms: float
    provider: str = ""  # who served it, as OpenRouter reports
    input_tokens: int = 0
    output_tokens: int = 0
    ok: bool = True
    error: str = ""
    # A streamed call stopped early because the client left (D-065). Not a failure: the
    # provider was fine. Its tokens still count toward cost.
    cancelled: bool = False
    # What OpenRouter charged. None until it says so; then the estimate isn't used.
    reported_cost_usd: Optional[float] = None

    @property
    def cost_usd(self) -> float:
        if self.reported_cost_usd is not None:
            return self.reported_cost_usd
        return estimate_cost_usd(self.model, self.input_tokens, self.output_tokens)

    def as_log(self) -> Dict[str, Any]:
        return {
            "event": "llm_call",
            "chain": self.chain,
            "provider": self.provider,
            "model": self.model,
            "durationMs": round(self.duration_ms, 1),
            "inputTokens": self.input_tokens,
            "outputTokens": self.output_tokens,
            "costUsd": round(self.cost_usd, 9),
            "costReported": self.reported_cost_usd is not None,
            "ok": self.ok,
            "cancelled": self.cancelled,
            "error": self.error[:200],
            "correlationId": get_correlation_id(),
        }


@dataclass
class Totals:
    calls: int = 0
    failures: int = 0
    cancelled: int = 0
    duration_ms: float = 0.0
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    cost_reported: int = 0  # calls whose cost is the real one, not the estimate
    by_chain: Dict[str, int] = field(default_factory=dict)
    # Successful calls only: shows when the fallback is answering instead of the main model.
    by_model: Dict[str, int] = field(default_factory=dict)


_totals = Totals()


def record(call: LLMCall) -> None:
    """Log one call and fold it into the process totals."""
    _totals.calls += 1
    if call.cancelled:
        _totals.cancelled += 1
    elif not call.ok:
        _totals.failures += 1
    _totals.duration_ms += call.duration_ms
    _totals.input_tokens += call.input_tokens
    _totals.output_tokens += call.output_tokens
    _totals.cost_usd += call.cost_usd
    _totals.cost_reported += call.reported_cost_usd is not None
    _totals.by_chain[call.chain] = _totals.by_chain.get(call.chain, 0) + 1
    if call.ok and not call.cancelled:
        _totals.by_model[call.model] = _totals.by_model.get(call.model, 0) + 1
    usage = _request_usage.get()
    if usage is not None:
        usage["calls"] += 1
        usage["costUsd"] += call.cost_usd
    log.info(json.dumps(call.as_log()))


def snapshot() -> Dict[str, Any]:
    """Process-lifetime totals. In-memory: a restart resets them, and a
    multi-instance deployment would need a real metrics backend."""
    calls = _totals.calls or 1
    return {
        "calls": _totals.calls,
        "failures": _totals.failures,
        "cancelled": _totals.cancelled,
        "meanDurationMs": round(_totals.duration_ms / calls, 1),
        "inputTokens": _totals.input_tokens,
        "outputTokens": _totals.output_tokens,
        "estimatedCostUsd": round(_totals.cost_usd, 6),
        "meanCostPerCallUsd": round(_totals.cost_usd / calls, 6),
        "costReportedCalls": _totals.cost_reported,
        "byChain": dict(_totals.by_chain),
        "byModel": dict(_totals.by_model),
    }


def reset() -> None:
    global _totals
    _totals = Totals()


# The call being made right now, so the client that gets the response can note its real cost on it.
_active_call: contextvars.ContextVar[Optional[LLMCall]] = contextvars.ContextVar("active_call", default=None)


def active_call() -> Optional[LLMCall]:
    return _active_call.get()


def note_usage(call: Optional[LLMCall], usage: Any, *, served_by: Any = None) -> None:
    """Put a response's own token counts and cost on its call. Missing or odd values are ignored."""
    if call is None:
        return
    if served_by:
        call.provider = str(served_by)
    if not isinstance(usage, dict):
        return
    call.input_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    call.output_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    cost = usage.get("cost")
    if isinstance(cost, (int, float)) and cost >= 0:
        call.reported_cost_usd = float(cost)


class timed:
    """Context manager that records a model call, success or failure."""

    def __init__(self, chain: str, model: str) -> None:
        self.call = LLMCall(model=model, chain=chain, duration_ms=0.0)
        self._start = 0.0
        self._outer: Optional[LLMCall] = None

    def __enter__(self) -> LLMCall:
        self._start = time.perf_counter()
        self._outer = _active_call.get()
        _active_call.set(self.call)
        return self.call

    def __exit__(self, exc_type, exc, tb) -> bool:
        # Set, not reset by token: a stream can be closed from another task than it began in.
        _active_call.set(self._outer)
        self.call.duration_ms = (time.perf_counter() - self._start) * 1000
        if exc_type is not None and issubclass(exc_type, (GeneratorExit, asyncio.CancelledError)):
            self.call.cancelled = True
        elif exc is not None:
            self.call.ok = False
            self.call.error = f"{exc_type.__name__}: {exc}"
        record(self.call)
        return False
