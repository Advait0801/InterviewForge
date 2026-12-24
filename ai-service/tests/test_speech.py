"""
Speech transcription: the error paths, and what is sent. OpenRouter is a local stand-in.
"""
import asyncio
import base64

import pytest
from fastapi.testclient import TestClient

from app.api import speech
from app.main import app

AUDIO = base64.b64encode(b"\x1aE\xdf\xa3 fake webm bytes").decode()


@pytest.fixture
def whisper(openrouter):
    """`whisper({...})` sets how the transcription model behaves; returns the requests it got."""

    def install(behaviour):
        openrouter.script[speech.config.TRANSCRIPTION_MODEL] = behaviour
        return openrouter.requests

    return install


@pytest.fixture
def client():
    return TestClient(app)


def test_transcribes_off_the_event_loop(client, whisper, monkeypatch):
    whisper({"text": "hello there"})
    on_loop = []

    def post(*args, _real=speech.post, **kwargs):
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)
        return _real(*args, **kwargs)

    monkeypatch.setattr(speech, "post", post)
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 200
    assert r.json() == {"transcript": "hello there"}
    assert on_loop == [False]


def test_a_rejected_recording_is_422_not_an_outage(client, whisper):
    whisper({"error": "bad_request"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 422
    assert r.json()["detail"] == speech.UNREADABLE_RECORDING


def test_provider_rate_limit_is_429(client, whisper):
    whisper({"error": "rate_limit"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 429


def test_provider_outage_stays_503(client, whisper):
    whisper({"error": "server_error"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 503


def test_silence_is_422(client, whisper):
    whisper({"text": "   "})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 422


def test_a_missing_model_is_an_outage_not_a_bad_recording(client, whisper):
    """OpenRouter answers 400 for both."""
    whisper({"error": "no_such_model"})
    assert client.post("/api/speech/transcribe", json={"audioBase64": AUDIO}).status_code == 503


@pytest.mark.parametrize(
    "body, expected",
    [
        ({"mimeType": "audio/webm;codecs=opus"}, "webm"),
        ({"mimeType": "audio/mp4"}, "mp4"),
        ({"mimeType": "audio/ogg;codecs=opus"}, "ogg"),
        ({"mimeType": "audio/webm", "filename": "answer.M4A"}, "m4a"),
        ({"mimeType": "audio/mp4", "filename": "answer"}, "mp4"),
    ],
)
def test_the_format_follows_the_real_recording(client, whisper, body, expected):
    requests = whisper({"text": "ok"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO, "language": "en", **body})
    assert r.status_code == 200
    assert requests[0]["body"] == {
        "model": "openai/whisper-1", "input_audio": {"data": AUDIO, "format": expected},
        "language": "en", "provider": {"data_collection": "deny"},
    }


def test_non_audio_mime_is_400_before_any_provider_call(client, whisper):
    requests = whisper({"text": "ok"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO, "mimeType": "text/html"})
    assert r.status_code == 400
    assert requests == []


def test_oversized_audio_is_413_before_any_provider_call(client, whisper, monkeypatch):
    monkeypatch.setattr(speech, "MAX_AUDIO_BYTES", 4)
    requests = whisper({"text": "ok"})
    r = client.post("/api/speech/transcribe", json={"audioBase64": AUDIO})
    assert r.status_code == 413
    assert requests == []


def test_evaluate_explanation_shares_the_422_mapping(client, whisper):
    whisper({"error": "bad_request"})
    r = client.post("/api/speech/evaluate-explanation", json={"audioBase64": AUDIO, "question": "Why?"})
    assert r.status_code == 422
