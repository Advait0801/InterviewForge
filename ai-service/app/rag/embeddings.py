"""
Embeddings, through OpenRouter (D-084).

One model, no fallback, on purpose: another model's vectors have other dimensions and another
geometry, so they can't share the Chroma collection. A failing call is tried again on the same
model (OpenRouter itself has more than one provider for it), then raised.
"""
from __future__ import annotations

import time
from typing import List

from app.core import config
from app.core.observability import timed
from app.llm.openrouter import ModelError, model_error, post, report

BATCH_SIZE = 128
ATTEMPTS = 3
RETRY_SECONDS = 0.5


class EmbeddingService:
    def _embed_batch(self, batch: List[str]) -> List[List[float]]:
        with timed("embedding", config.EMBEDDING_MODEL) as call:
            body = post(
                "/embeddings",
                # Plain floats: the default some clients ask for (base64) isn't promised here.
                {"model": config.EMBEDDING_MODEL, "input": batch, "encoding_format": "float"},
                timeout=config.EMBEDDING_TIMEOUT_SECONDS,
                call=call,
            )
            rows = sorted(body.get("data") or [], key=lambda row: row.get("index", 0))
            if len(rows) != len(batch):
                raise ModelError("failed", detail=f"{len(rows)} embeddings for {len(batch)} texts")
            return [row["embedding"] for row in rows]

    def embed(self, texts: List[str]) -> List[List[float]]:
        """One vector per text, in order. Raises ModelError."""
        out: List[List[float]] = []
        for start in range(0, len(texts), BATCH_SIZE):
            for attempt in range(1, ATTEMPTS + 1):
                try:
                    out.extend(self._embed_batch(texts[start : start + BATCH_SIZE]))
                    break
                except Exception as exc:
                    error = model_error(exc)
                    if error is None:
                        raise
                    again = attempt < ATTEMPTS and error.kind in ("rate_limited", "timeout", "failed")
                    report(error, chain="embedding", model=config.EMBEDDING_MODEL, then="trying again" if again else "")
                    if not again:
                        raise error from exc
                    time.sleep(RETRY_SECONDS * attempt)
        return out
