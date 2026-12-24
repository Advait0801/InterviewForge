"""
A stand-in for OpenRouter on a local port, so tests drive the real pinned client over real HTTP.

Response and error bodies are copied from live responses (2026-12-24) or, for the ones that need
a spent account, from OpenRouter's docs (errors-and-debugging, limits).
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

USAGE = {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120, "cost": 0.000123}
SECRET = "user_CANARY"  # in every error body, as live: must never reach a response


def error(code, message, **metadata):
    return {"error": {"code": code, "message": message, "metadata": metadata}, "user_id": SECRET}


# name -> (status, body, headers)
ERRORS = {
    "bad_key": (401, error(401, "User not found."), {}),
    "no_credit": (402, error(402, "Insufficient credits. Add more using https://openrouter.ai/settings/credits",
                             limit_source="openrouter_credits"), {}),
    "key_limit": (403, error(403, "Key limit exceeded (total limit). $5.00 of $5.00 used.",
                             limit_source="openrouter_key_limit", limit_usd=5, spend_usd=5), {}),
    "key_limit_plain": (403, error(403, "Key limit exceeded (total limit)."), {}),
    "rate_limit": (429, error(429, "Provider returned error", provider_name="Google AI Studio"), {"Retry-After": "7"}),
    "too_many_running": (402, error(402, "In-flight budget", limit_source="openrouter_in_flight_budget"), {"Retry-After": "2"}),
    "server_error": (502, error(502, "Provider returned error"), {}),
    "no_such_model": (400, error(400, "google/gone is not a valid model ID"), {}),
    "retired_model": (404, error(404, "No endpoints found for google/gone."), {}),
    "bad_request": (400, error(400, "HTTP 400: Invalid file format."), {}),
    "blocked": (403, error(403, "Request blocked: flagged input"), {}),
    "html": (200, "<html>gateway</html>", {}),
    "error_in_200": (200, error(502, "upstream broke"), {}),
}


class FakeOpenRouter:
    """`script[model]` says how a model behaves; every request is kept in `requests`.

    A behaviour is a dict: {"text": str} answers, {"pieces": [...]} streams those pieces, plus
    {"error": name} | {"hang": seconds} before answering, and for streams {"then": "hang" | "error"
    | "drop"} after the pieces. "usage": None leaves the usage out.
    """

    def __init__(self, port=0):
        self.requests, self.script = [], {}
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.requests.append({"path": self.path, "body": body, "auth": self.headers.get("Authorization")})
                try:
                    fake.answer(self, body)
                except (BrokenPipeError, ConnectionResetError):
                    fake.requests[-1]["left"] = True

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/api/v1"

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    @property
    def models(self):
        return [r["body"]["model"] for r in self.requests]

    def answer(self, http, body):
        plan = self.script.get(body["model"], {"text": '{"question": "ok"}'})
        if isinstance(plan, list):  # one behaviour per request
            plan = plan.pop(0) if len(plan) > 1 else plan[0]
        time.sleep(plan.get("hang", 0))
        if plan.get("drip"):  # a plain answer that never comes, with OpenRouter's padding meanwhile
            http.send_response(200)
            http.send_header("Content-Type", "application/json")
            http.send_header("Connection", "close")
            http.end_headers()
            for _ in range(int(plan["drip"] * 20)):
                http.wfile.write(b" ")
                http.wfile.flush()
                time.sleep(0.05)
            http.close_connection = True
            return
        if "error" in plan:
            status, payload, headers = ERRORS[plan["error"]]
            return self.send(http, status, payload, headers)
        usage = {} if plan.get("usage", USAGE) is None else {"usage": plan.get("usage", USAGE)}
        if http.path.endswith("/embeddings"):
            data = [{"index": i, "embedding": [float(len(t)), 1.0]} for i, t in enumerate(body["input"])]
            return self.send(http, 200, {"data": list(reversed(data)), "provider": "OpenAI", **usage})
        if http.path.endswith("/transcriptions"):
            return self.send(http, 200, {"text": plan["text"], **usage})
        base = {"id": "gen-1", "model": body["model"], "provider": "Google", "created": 1}
        if not body.get("stream"):
            choice = {"index": 0, "finish_reason": plan.get("finish", "stop"),
                      "message": {"role": "assistant", "content": plan["text"]}}
            return self.send(http, 200, {**base, "object": "chat.completion", "choices": [choice], **usage})
        self.stream(http, plan, {**base, "object": "chat.completion.chunk"}, usage)

    def send(self, http, status, payload, headers={}):
        raw = (payload if isinstance(payload, str) else json.dumps(payload)).encode()
        http.send_response(status)
        for key, value in {"Content-Type": "text/html" if isinstance(payload, str) else "application/json",
                           "Content-Length": str(len(raw)), **headers}.items():
            http.send_header(key, value)
        http.end_headers()
        http.wfile.write(raw)

    def stream(self, http, plan, base, usage):
        http.send_response(200)
        http.send_header("Content-Type", "text/event-stream")
        http.send_header("Connection", "close")
        http.end_headers()
        http.close_connection = True

        def event(delta, finish=None, **extra):
            choice = {"index": 0, "delta": {"role": "assistant", "content": delta}, "finish_reason": finish}
            http.wfile.write(f"data: {json.dumps({**base, 'choices': [choice], **extra})}\n\n".encode())
            http.wfile.flush()

        def padding(seconds):
            """What OpenRouter sends while a model is silent. It must not count as an answer."""
            end = time.time() + seconds
            while time.time() < end:
                http.wfile.write(b": OPENROUTER PROCESSING\n\n")
                http.wfile.flush()
                time.sleep(0.02)

        padding(plan.get("pad", 0))
        event("")  # live streams open or close with an empty piece
        for piece in plan.get("pieces", [plan.get("text", "")]):
            event(piece)
            time.sleep(plan.get("gap", 0))
        if plan.get("then") == "hang":
            padding(plan.get("for", 5))
        if plan.get("then") == "drop":
            return
        if plan.get("then") == "error":
            return event("", "error", **{"error": ERRORS["server_error"][1]["error"]})
        event("", "stop")
        event("", "stop", **usage)  # the usage rides on a repeat of the last choice
        http.wfile.write(b"data: [DONE]\n\n")
