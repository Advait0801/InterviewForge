"""Run model calls on exactly one model, so an evaluation never mixes two."""
from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator

from app.core import config


@contextmanager
def only_model(model: str) -> Iterator[None]:
    """No fallback inside this block: a call `model` can't answer raises."""
    saved = (config.LLM_MODEL, config.LLM_FALLBACK_MODEL)
    config.LLM_MODEL, config.LLM_FALLBACK_MODEL = model, ""
    try:
        yield
    finally:
        config.LLM_MODEL, config.LLM_FALLBACK_MODEL = saved
