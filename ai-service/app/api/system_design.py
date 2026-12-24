from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.llm.chains import invoke_with_fallback, system_design_analysis_chain
from app.api.streaming import llm_error
from app.api.schemas import SystemDesignAnalysisOutput, documented

router = APIRouter(prefix="/api/system-design", tags=["system-design"])


class SystemDesignAnalysisRequest(BaseModel):
    prompt: str = Field(..., description="System design interview prompt.")
    explanation: str = Field(..., description="Candidate explanation text or transcript.")
    company: Optional[str] = Field(default=None, description="Optional company context.")


@router.post("/analyze", responses=documented(SystemDesignAnalysisOutput))
async def analyze(req: SystemDesignAnalysisRequest):
    if not req.prompt.strip():
        raise HTTPException(status_code=400, detail="prompt is required")
    if not req.explanation.strip():
        raise HTTPException(status_code=400, detail="explanation is required")

    company_hint = f"Company context: {req.company}" if req.company else "No company context provided."
    try:
        result = await invoke_with_fallback(
            system_design_analysis_chain,
            {
                "prompt": f"{req.prompt}\n\n{company_hint}",
                "explanation": req.explanation,
            },
        )
    except Exception as exc:
        raise llm_error(exc)

    return result
