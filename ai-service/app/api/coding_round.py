"""Grading a finished AI-assisted coding round (D-083)."""
import asyncio
from typing import List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from app.api.schemas import CodingRoundGrades, documented
from app.api.streaming import llm_error
from app.interview.coding_assistant import Language
from app.interview.coding_round import Message, UnusableGrades, chat_prompt, from_candidate, quality_prompt, read_communication, read_quality
from app.llm.chains import coding_round_chat_chain, coding_round_quality_chain, invoke_with_fallback

router = APIRouter(prefix="/api/coding-round", tags=["coding-round"])

# The backend trims to these first (services/limits.ts).
MAX_DIFF_CHARS = 41_000
MAX_CHAT_CHARS = 31_000


class RoundPart(BaseModel):
    title: str = Field(..., max_length=200)
    brief: str = Field(..., max_length=4_000)


class CodingRoundGradeRequest(BaseModel):
    language: Language = Field(default="python3", description="The project's language.")
    project_title: str = Field(..., max_length=200)
    parts: List[RoundPart] = Field(..., min_length=1, max_length=10)
    diff: str = Field(..., max_length=MAX_DIFF_CHARS, description="The final change as a unified diff; blank skips the quality grades.")
    chat: List[Message] = Field(..., max_length=300, description="Oldest first; with nothing from the candidate, the communication grades are skipped.")

    @model_validator(mode="after")
    def _bounded(self):
        if sum(len(m.content) for m in self.chat) > MAX_CHAT_CHARS:
            raise ValueError(f"chat is longer than {MAX_CHAT_CHARS} characters")
        return self


@router.post("/grade", responses=documented(CodingRoundGrades))
async def grade(req: CodingRoundGradeRequest):
    quality = bool(req.diff.strip())
    if not quality and not from_candidate(req.chat):
        raise HTTPException(status_code=400, detail="There is nothing to grade")
    parts = [(p.title, p.brief) for p in req.parts]

    async def grade_change():
        return read_quality(await invoke_with_fallback(coding_round_quality_chain, quality_prompt(req.project_title, parts, req.diff, req.language)))

    async def grade_chat():
        return read_communication(await invoke_with_fallback(coding_round_chat_chain, chat_prompt(req.project_title, parts, req.chat, req.language)), req.chat)

    async def nothing():
        return None

    try:
        # Two calls, so nothing written in the chat can argue for the code, or the other way round.
        change, chat = await asyncio.gather(grade_change() if quality else nothing(), grade_chat() if from_candidate(req.chat) else nothing())
        return {"quality": change, "communication": chat}
    except UnusableGrades as exc:
        raise HTTPException(status_code=503, detail=f"LLM unavailable: incomplete output ({exc})")
    except Exception as exc:
        raise llm_error(exc)
