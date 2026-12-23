"""Grading a finished AI-assisted coding round (D-083)."""
from typing import List, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from app.api.schemas import CodingRoundGrades, documented
from app.api.streaming import llm_error
from app.interview.coding_round import UnusableGrades, grade_prompt, has_candidate, read_grades
from app.llm.chains import coding_round_grade_chain, invoke_with_fallback

router = APIRouter(prefix="/api/coding-round", tags=["coding-round"])

# The backend trims to these first (services/limits.ts).
MAX_DIFF_CHARS = 41_000
MAX_CHAT_CHARS = 31_000


class RoundPart(BaseModel):
    title: str = Field(..., max_length=200)
    brief: str = Field(..., max_length=4_000)


class RoundMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class CodingRoundGradeRequest(BaseModel):
    project_title: str = Field(..., max_length=200)
    parts: List[RoundPart] = Field(..., min_length=1, max_length=10)
    diff: str = Field(..., max_length=MAX_DIFF_CHARS, description="The final change as a unified diff; blank skips the quality grades.")
    chat: List[RoundMessage] = Field(..., max_length=300, description="Oldest first; with nothing from the candidate, the communication grades are skipped.")

    @model_validator(mode="after")
    def _bounded(self):
        if sum(len(m.content) for m in self.chat) > MAX_CHAT_CHARS:
            raise ValueError(f"chat is longer than {MAX_CHAT_CHARS} characters")
        return self


@router.post("/grade", responses=documented(CodingRoundGrades))
async def grade(req: CodingRoundGradeRequest):
    chat = [(m.role, m.content) for m in req.chat]
    quality, communication = bool(req.diff.strip()), has_candidate(chat)
    if not quality and not communication:
        raise HTTPException(status_code=400, detail="There is nothing to grade")
    payload = grade_prompt(req.project_title, [(p.title, p.brief) for p in req.parts], req.diff, chat)
    try:
        raw = await invoke_with_fallback(coding_round_grade_chain, payload)
        return read_grades(raw, quality=quality, communication=communication, said=[text for role, text in chat if role == "user"])
    except UnusableGrades as exc:
        raise HTTPException(status_code=503, detail=f"LLM unavailable: incomplete output ({exc})")
    except Exception as exc:
        raise llm_error(exc)
