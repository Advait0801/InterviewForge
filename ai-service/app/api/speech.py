import base64
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.core import config
from app.core.observability import timed
from app.llm.chains import invoke_with_fallback, voice_explanation_rubric_chain
from app.llm.openrouter import ModelError, post, report
from app.api.streaming import llm_error
from app.api.schemas import TranscriptResponse, VoiceEvaluationResponse, documented

router = APIRouter(prefix="/api/speech", tags=["speech"])


class TranscribeRequest(BaseModel):
    audioBase64: str = Field(description="Base64-encoded audio bytes.")
    mimeType: str = Field(default="audio/webm")
    filename: Optional[str] = Field(default=None, description="Defaults to recording.<ext> for mimeType.")
    language: Optional[str] = Field(default=None, description="Optional BCP-47 language hint, e.g. en.")


class EvaluateExplanationRequest(TranscribeRequest):
    question: str = Field(..., description="Interview question being answered.")
    context: Optional[str] = Field(default="", description="Optional reference context.")


def _decode_audio(audio_b64: str) -> bytes:
    try:
        return base64.b64decode(audio_b64, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid audioBase64 payload: {exc}")


# Whisper is told the container by name, so a Safari recording (audio/mp4) sent as "webm" is
# rejected as unreadable.
_FORMAT_BY_MIME = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
    "audio/x-m4a": "m4a",
    "audio/m4a": "m4a",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
}
_FORMATS = {"flac", "m4a", "mp3", "mp4", "mpeg", "mpga", "oga", "ogg", "wav", "webm"}

# Whisper's upload limit.
MAX_AUDIO_BYTES = 25 * 1024 * 1024

UNREADABLE_RECORDING = (
    "The recording could not be transcribed. It may be too short, silent or in an "
    "unsupported format. Record at least a second of speech and try again."
)


def _audio_format(req: TranscribeRequest) -> str:
    mime = req.mimeType.split(";", 1)[0].strip().lower()
    if not mime.startswith("audio/"):
        raise HTTPException(status_code=400, detail=f"mimeType must be an audio type, got {req.mimeType!r}.")
    extension = (req.filename or "").rpartition(".")[2].lower()
    return extension if extension in _FORMATS else _FORMAT_BY_MIME.get(mime, "webm")


def _transcribe_audio(req: TranscribeRequest) -> str:
    """Blocking: makes a synchronous provider call. Run it via run_in_threadpool."""
    audio_format = _audio_format(req)
    audio_bytes = _decode_audio(req.audioBase64)
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="audioBase64 decoded to empty payload.")
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Recording is larger than the 25 MB transcription limit.")

    # JSON, not the multipart form the OpenAI client would send: only this shape has a field for
    # the privacy setting.
    body = {
        "model": config.TRANSCRIPTION_MODEL,
        "input_audio": {"data": base64.b64encode(audio_bytes).decode(), "format": audio_format},
        **({"language": req.language} if req.language else {}),
    }
    try:
        with timed("transcription", config.TRANSCRIPTION_MODEL) as call:
            response = post("/audio/transcriptions", body, timeout=config.TRANSCRIPTION_TIMEOUT_SECONDS, call=call)
    except ModelError as error:
        report(error, chain="transcription", model=config.TRANSCRIPTION_MODEL)
        if error.kind == "rejected":
            # The provider rejected the audio itself: retrying the same bytes cannot help,
            # so this is the caller's problem (422), not an outage (503).
            raise HTTPException(status_code=422, detail=UNREADABLE_RECORDING)
        if error.kind == "rate_limited":
            raise HTTPException(status_code=429, detail=f"Speech transcription rate limited: {error}")
        raise HTTPException(status_code=503, detail=f"Speech transcription failed: {error}")

    text = str(response.get("text") or "").strip()
    if not text:
        raise HTTPException(status_code=422, detail="No speech was detected in the recording.")
    return text


@router.post("/transcribe", responses=documented(TranscriptResponse))
async def transcribe(req: TranscribeRequest):
    # The provider call is synchronous; on the event loop it would stall every other
    # request this worker is serving for the length of the transcription.
    transcript = await run_in_threadpool(_transcribe_audio, req)
    return {"transcript": transcript}


@router.post("/evaluate-explanation", responses=documented(VoiceEvaluationResponse))
async def evaluate_explanation(req: EvaluateExplanationRequest):
    transcript = await run_in_threadpool(_transcribe_audio, req)

    try:
        rubric = await invoke_with_fallback(
            voice_explanation_rubric_chain,
            {
                "question": req.question,
                "transcript": transcript,
                "context": req.context or "No additional context provided.",
            },
        )
    except Exception as exc:
        raise llm_error(exc)

    return {
        "transcript": transcript,
        "evaluation": rubric,
    }
