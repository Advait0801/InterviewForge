"""The chat assistant of the AI-assisted coding round (D-082)."""
from typing import List, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field, model_validator

from app.api.schemas import CodingAssistantStreamEvent, documented
from app.api.streaming import EventStreamResponse, IncompleteOutput, stream_reply
from app.core import config
from app.interview.coding_assistant import (
    MAX_REPLY_CHARS,
    Language,
    SourceFile,
    chat_messages,
    is_cut_off,
    starting_as_usual,
    system_prompt,
    with_prepared_files,
)
from app.llm.chains import astream_with_fallback, coding_assistant_chain, is_next

router = APIRouter(prefix="/api/coding-assistant", tags=["coding-assistant"])

# The backend applies the same bounds first and trims old history (services/limits.ts).
MAX_MESSAGE_CHARS = 8_000
MAX_HISTORY_MESSAGES = 20
MAX_HISTORY_CHARS = 40_000
MAX_FILES = 60
MAX_PROJECT_CHARS = 80_000


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class CodingAssistantRequest(BaseModel):
    language: Language = Field(default="python3", description="The project's language.")
    part_title: str = Field(..., max_length=200)
    part_brief: str = Field(..., max_length=4_000)
    files: List[SourceFile] = Field(..., min_length=1, max_length=MAX_FILES)
    history: List[ChatTurn] = Field(default=[], max_length=MAX_HISTORY_MESSAGES)
    message: str = Field(..., min_length=1, max_length=MAX_MESSAGE_CHARS)
    prepared: List[SourceFile] = Field(
        default=[], max_length=5, description="Files to put in the reply word for word; the model writes the text around them."
    )

    @model_validator(mode="after")
    def _bounded(self):
        if sum(len(f.content) for f in [*self.files, *self.prepared]) > MAX_PROJECT_CHARS:
            raise ValueError(f"files are longer than {MAX_PROJECT_CHARS} characters together")
        if sum(len(t.content) for t in self.history) > MAX_HISTORY_CHARS:
            raise ValueError(f"history is longer than {MAX_HISTORY_CHARS} characters")
        return self


def build_payload(req: CodingAssistantRequest) -> dict:
    """The chain's input: everything the model is told."""
    return {
        "system": system_prompt(req.part_title, req.part_brief, bool(req.prepared), req.language),
        "messages": chat_messages(req.files, [(t.role, t.content) for t in req.history], req.message, req.prepared),
    }


@router.post(
    "/chat/stream",
    response_class=EventStreamResponse,
    responses=documented(CodingAssistantStreamEvent),
)
async def chat_stream(req: CodingAssistantRequest):
    """One reply to the candidate, streamed; the event contract is the interview streams' (D-065)."""
    # The assistant's own model is the most honest about code, planted code included, and says so while
    # explaining it. So the main model writes the words around prepared code (D-082, D-086).
    if req.prepared:
        source = astream_with_fallback(coding_assistant_chain, build_payload(req))
        source = with_prepared_files(starting_as_usual(source) if is_next(config.ASSISTANT_MODEL) else source, req.prepared)
    else:
        source = astream_with_fallback(coding_assistant_chain, build_payload(req), first=config.ASSISTANT_MODEL)
    parts: List[str] = []
    length = 0

    def read(text: object) -> str:
        nonlocal length
        parts.append(str(text))
        length += len(parts[-1])
        if length > MAX_REPLY_CHARS:
            raise RuntimeError(f"the reply passed {MAX_REPLY_CHARS} characters")
        return parts[-1]

    def finish() -> dict:
        reply = "".join(parts)
        if not reply.strip():
            raise IncompleteOutput("empty reply")
        if is_cut_off(reply):
            raise IncompleteOutput("cut off inside a code block")
        return {"reply": reply}

    return await stream_reply(source, read=read, finish=finish)
