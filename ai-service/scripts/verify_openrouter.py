"""Check the OpenRouter layer against OpenRouter itself (D-084).

    docker compose exec ai-service python scripts/verify_openrouter.py            # everything, about $0.02
    docker compose exec ai-service python scripts/verify_openrouter.py --only cost

It starts its own copy of the ai-service with GEMINI_API_KEY and OPENAI_API_KEY blank, behind a
proxy that forwards to OpenRouter. The proxy sees every request as it leaves, and can make one
model fail on purpose. The running service isn't touched. Everything sent is synthetic.

  voice     webm and mp4 recordings are transcribed; bad ones get their statuses
  fallback  the main model hangs, answers 429 or 5xx, or doesn't exist, plain and streaming;
            a failure after text was shown doesn't switch models
  account   no credit, key limit reached, bad key: one try, a clear log line, a plain 503
  cost      what the service reports against what OpenRouter billed, over 20+ mixed calls
  privacy   the setting is on every request that left, and OpenRouter acts on it

A spent key can't be produced on demand, so those two answers are replayed from OpenRouter's docs;
the bad key and the missing model are real.
"""
import argparse
import base64
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
from app.core import config  # noqa: E402

REAL = "https://openrouter.ai/api/v1"
KEY = config.OPENROUTER_API_KEY
AUTH = {"Authorization": f"Bearer {KEY}"}
PORT = 8099
CHILD = f"http://127.0.0.1:{PORT}"
SPEECH = os.path.join(ROOT, "app/eval/fixtures/speech")
MAIN, FALLBACK = config.LLM_MODEL, config.LLM_FALLBACK_MODEL
LIMITS = {"LLM_TIMEOUT_SECONDS": "12", "LLM_FIRST_TEXT_TIMEOUT_SECONDS": "6", "LLM_STREAM_GAP_TIMEOUT_SECONDS": "4"}
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}{' -- ' + str(detail) if detail else ''}", flush=True)


class Proxy:
    """Forwards to OpenRouter and keeps what was sent. `fault` = (model, kind) breaks one model."""

    CANNED = {
        "429": (429, {"code": 429, "message": "Provider returned error"}),
        "502": (502, {"code": 502, "message": "Provider returned error"}),
        "no_credit": (402, {"code": 402, "message": "Insufficient credits. Add more using https://openrouter.ai/settings/credits",
                            "metadata": {"limit_source": "openrouter_credits"}}),
        "key_limit": (403, {"code": 403, "message": "Key limit exceeded (total limit). $5.00 of $5.00 used.",
                            "metadata": {"limit_source": "openrouter_key_limit"}}),
    }

    def __init__(self):
        self.seen, self.fault = [], None
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers["Content-Length"]))
                body = json.loads(raw)
                row = {"path": self.path, "model": body["model"], "stream": bool(body.get("stream")), "provider": body.get("provider"), "id": None}
                proxy.seen.append(row)
                kind = proxy.fault[1] if proxy.fault and proxy.fault[0] in (body["model"], "*") else None
                try:
                    proxy.forward(self, raw, row, kind)
                except (BrokenPipeError, ConnectionResetError):
                    pass  # the service gave up on this call, which is what some faults are for

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def forward(self, http, raw, row, kind):
        def head(status, kind="application/json"):
            http.send_response(status)
            http.send_header("Content-Type", kind)
            http.end_headers()

        def pad(seconds):
            for _ in range(int(seconds * 5)):
                http.wfile.write(b": OPENROUTER PROCESSING\n\n" if row["stream"] else b" ")
                http.wfile.flush()
                time.sleep(0.2)

        if kind in self.CANNED:
            status, error = self.CANNED[kind]
            head(status)
            http.wfile.write(json.dumps({"error": error, "user_id": "user_CANARY"}).encode())
            return
        if kind == "hang":  # accepted, padded, never answered
            head(200, "text/event-stream" if row["stream"] else "application/json")
            return pad(20)
        with httpx.stream("POST", REAL + http.path, content=raw, timeout=120,
                          headers={"Authorization": http.headers["Authorization"], "Content-Type": "application/json"}) as r:
            head(r.status_code, r.headers.get("content-type", "application/json"))
            if r.status_code == 200:
                row["id"] = r.headers.get("x-generation-id")
            if not row["stream"]:
                http.wfile.write(r.read())
                return
            shown = 0
            for line in r.iter_lines():
                http.wfile.write((line + "\n").encode())
                http.wfile.flush()
                if kind in ("then_error", "then_hang") and line.startswith("data: {"):
                    shown += len(json.loads(line[6:])["choices"][0]["delta"].get("content") or "")
                    if shown > 60:
                        if kind == "then_hang":
                            return pad(20)
                        broken = {"id": "x", "object": "chat.completion.chunk", "created": 1, "model": row["model"],
                                  "error": {"code": 502, "message": "Provider disconnected user_CANARY"},
                                  "choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": "error"}]}
                        http.wfile.write(f"\ndata: {json.dumps(broken)}\n\n".encode())
                        return


class Child:
    """This checkout's ai-service in its own process, with only the OpenRouter key."""

    def __init__(self, proxy, **env):
        self.log = open("/tmp/verify_openrouter.log", "w+")
        self.process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(PORT), "--log-level", "warning"],
            cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT,
            env={**os.environ, "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "OPENROUTER_BASE_URL": proxy.url,
                 "RAG_CACHE_ENABLED": "false", **LIMITS, **env},
        )
        for _ in range(100):
            try:
                httpx.get(CHILD + "/health", timeout=1)
                return
            except httpx.HTTPError:
                time.sleep(0.2)
        raise SystemExit("the service didn't start: " + self.logged())

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.process.terminate()
        self.process.wait(10)

    def logged(self):
        self.log.flush()
        with open(self.log.name) as fh:
            return fh.read()


def post(path, body):
    return httpx.post(CHILD + path, json=body, timeout=90)


def plain():
    return post("/api/interview/hint", {"company": "google", "stage": "coding", "level": 1,
                                        "question": "Find two numbers in a list that add up to a target."})


def stream():
    """(status, events) of one streamed reply."""
    body = {"company": "google", "stage": "coding", "question": "Find two numbers that add up to a target.",
            "answer": "Two nested loops.", "evaluation": {"score": 4, "weaknesses": ["quadratic time"]}}
    with httpx.stream("POST", CHILD + "/api/interview/generate-followup/stream", json=body, timeout=90) as r:
        raw = r.read().decode()
        if r.status_code != 200:
            return r.status_code, json.loads(raw)
        return 200, [json.loads(line[6:]) for line in raw.splitlines() if line.startswith("data: ")]


def speech(name, mime, **extra):
    with open(os.path.join(SPEECH, name), "rb") as fh:
        audio = base64.b64encode(fh.read()).decode()
    return post("/api/speech/transcribe", {"audioBase64": audio, "mimeType": mime, **extra})


def voice(proxy):
    with Child(proxy):
        for name, mime in (("answer.webm", "audio/webm;codecs=opus"), ("answer.mp4", "audio/mp4")):
            r = speech(name, mime)
            text = r.json().get("transcript", "")
            check(f"{name} is transcribed", r.status_code == 200 and "hashmap" in text.lower().replace(" ", ""), text or r.text)
        junk = base64.b64encode(b"not audio at all" * 20).decode()
        check("an unreadable recording is 422", post("/api/speech/transcribe", {"audioBase64": junk}).status_code == 422)
        check("a type that isn't audio is 400", speech("answer.webm", "text/html").status_code == 400)
        check("invalid base64 is 400", post("/api/speech/transcribe", {"audioBase64": "%%%"}).status_code == 400)
        r = post("/api/speech/evaluate-explanation", {"question": "How would you find a pair with a given sum?", "mimeType": "audio/webm",
                 "audioBase64": base64.b64encode(open(os.path.join(SPEECH, "answer.webm"), "rb").read()).decode()})
        check("a spoken answer is graded", r.status_code == 200 and 1 <= r.json()["evaluation"]["overallScore"] <= 10, r.status_code)


def fallback(proxy):
    # A new process each: a model that just failed is left alone for a while.
    for name, kind in (("timeout", "hang"), ("429", "429"), ("5xx", "502")):
        for how in (0, 1):
            with Child(proxy):
                proxy.fault = (MAIN, kind)
                proxy.seen.clear()
                began = time.time()
                if how == 0:
                    r = plain()
                    ok = r.status_code == 200 and bool(r.json().get("hint"))
                else:
                    status, events = stream()
                    ok = status == 200 and events[-1]["type"] == "done"
                tried = [s["model"] for s in proxy.seen]
                check(f"{name}, {'streaming' if how else 'plain'}: the fallback answers", ok and tried == [MAIN, FALLBACK],
                      f"{' then '.join(tried)}, {time.time() - began:.1f} s")
                proxy.fault = None
    gone = "google/gemini-that-was-retired"
    for how in (0, 1):
        with Child(proxy, LLM_MODEL=gone):
            proxy.seen.clear()
            if how == 0:
                ok = plain().status_code == 200
            else:
                status, events = stream()
                ok = status == 200 and events[-1]["type"] == "done"
            tried = [s["model"] for s in proxy.seen]
            check(f"a model that doesn't exist (real), {'streaming' if how else 'plain'}", ok and tried == [gone, FALLBACK], " then ".join(tried))
    for kind, what in (("then_error", "an error"), ("then_hang", "a hang")):
        with Child(proxy):
            proxy.fault = (MAIN, kind)
            proxy.seen.clear()
            status, events = stream()
            tried = [s["model"] for s in proxy.seen]
            text = "".join(e.get("text", "") for e in events if e["type"] == "delta")
            check(f"{what} after text was shown: no second model, an error event",
                  status == 200 and text and tried == [MAIN] and events[-1]["type"] == "error" and events[-1]["status"] == 503
                  and "CANARY" not in json.dumps(events), f"{len(text)} characters shown, then {events[-1].get('detail')}")
            proxy.fault = None


def account(proxy):
    def three_ways(child, name, reason):
        proxy.seen.clear()
        answers = {"plain": plain(), "voice": speech("answer.webm", "audio/webm"), "search": post("/api/rag/query", {"query": "x"})}
        status, body = stream()
        bodies = {k: (r.status_code, r.json()["detail"]) for k, r in answers.items()} | {"streaming": (status, body["detail"])}
        clean = all(s == 503 and "unavailable right now" in d and "CANARY" not in d and "openrouter" not in d.lower() for s, d in bodies.values())
        check(f"{name}: a plain 503 everywhere", clean, bodies["plain"])
        check(f"{name}: one try each", len(proxy.seen) == 4, len(proxy.seen))
        lines = [json.loads(l) for l in child.logged().splitlines() if "model_account_problem" in l]
        check(f"{name}: a clear log line each", len(lines) == 4 and all(reason in l["detail"] for l in lines), json.dumps(lines[0]) if lines else "none")
        check(f"{name}: no key in the log", "sk-or-" not in child.logged())

    for name, kind, reason in (("no credit", "no_credit", "Insufficient credits"), ("key limit reached", "key_limit", "Key limit exceeded")):
        with Child(proxy) as child:
            proxy.fault = ("*", kind)
            three_ways(child, name, reason)
            proxy.fault = None
    with Child(proxy, OPENROUTER_API_KEY="sk-or-v1-" + "0" * 64) as child:
        three_ways(child, "bad key (real)", "401")


def settled_usage():
    """The key's total once it stops moving: earlier calls reach it up to a minute late."""
    last, since = None, time.time()
    while time.time() - since < 45:
        usage = httpx.get(f"{REAL}/key", headers=AUTH, timeout=30).json()["data"]["usage"]
        if usage != last:
            last, since = usage, time.time()
        time.sleep(5)
    return last


def cost(proxy):
    questions = ["binary search on a rotated array", "how does consistent hashing work", "tell me about a conflict", "CAP theorem", "LRU cache", "rate limiter"]
    with Child(proxy):
        proxy.seen.clear()
        before = settled_usage()
        for q in questions:
            post("/api/rag/query", {"query": q, "answer": False})
        for _ in range(5):
            plain()
            stream()
        for company in ("amazon", "google", "netflix-is-not-here"):
            post("/api/interview/next-question", {"company": company, "stage": "behavioral"})
        post("/api/rag/query", {"query": "sharding", "answer": True})
        speech("answer.webm", "audio/webm"), speech("answer.mp4", "audio/mp4")
        metrics = httpx.get(CHILD + "/metrics/llm").json()
    reported, ids = metrics["estimatedCostUsd"], [s["id"] for s in proxy.seen if s["id"]]
    check("every call reported its real cost", metrics["costReportedCalls"] == metrics["calls"] >= 20, f"{metrics['costReportedCalls']} of {metrics['calls']}: {metrics['byChain']}")
    time.sleep(8)  # billing records follow the response by a few seconds
    billed, missing = 0.0, 0
    for i in ids:
        for _ in range(6):
            r = httpx.get(f"{REAL}/generation", params={"id": i}, headers=AUTH, timeout=30)
            if r.status_code == 200:
                billed += r.json()["data"]["total_cost"]
                break
            time.sleep(3)
        else:
            missing += 1
    check("reported matches billed, call by call, within 5%", not missing and len(ids) == metrics["calls"] and abs(reported - billed) <= 0.05 * billed,
          f"reported ${reported:.6f}, billed ${billed:.6f} over {len(ids)} calls, {missing} records missing")
    spent = settled_usage() - before
    check("the key's own usage moved by the same amount", spent and abs(reported - spent) <= 0.05 * spent, f"${spent:.6f}")


def privacy(proxy):
    if not proxy.seen:
        with Child(proxy):
            plain(), stream(), speech("answer.webm", "audio/webm"), post("/api/rag/query", {"query": "x", "answer": False})
    kinds = {}
    for s in proxy.seen:
        kinds.setdefault((s["path"].replace("/chat/", ""), "stream" if s["stream"] else "plain"), []).append(s["provider"])
    check("it left with chat, streaming, embeddings and transcription", len(kinds) == 4, {" ".join(k): len(v) for k, v in kinds.items()})
    check("on every request", all(p == {"data_collection": "deny"} for ps in kinds.values() for p in ps))
    # Does OpenRouter act on it? Ask for a free model whose only provider stores or trains on data.
    chat = {"messages": [{"role": "user", "content": "Say hi."}], "max_tokens": 5}
    listed = {m["id"] for m in httpx.get(f"{REAL}/models", timeout=30).json()["data"]}
    for what, path, models, body in (
        ("chat", "/chat/completions", [m for m in listed if m.endswith(":free")], chat),
        ("embeddings", "/embeddings", ["nvidia/nemotron-3.5-embed-1b:free", "nvidia/nemotron-3.5-embed-8b:free"], {"input": "hi"}),
    ):
        proof = None
        for model in models[:8]:
            answers = {}
            for setting in ("deny", "allow"):
                r = httpx.post(REAL + path, headers=AUTH, timeout=60, json={"model": model, **body, "provider": {"data_collection": setting}})
                answers[setting] = (r.status_code, "" if r.status_code == 200 else str((r.json().get("error") or {}).get("message"))[:110])
            if answers["deny"][0] == 404 and answers["allow"][0] != 404:
                proof = (model, answers)
                break
        check(f"{what}: `deny` turns away a provider that keeps data, `allow` doesn't", proof, proof or f"no such model among {models[:8]}: {answers}")
        bad = httpx.post(REAL + path, headers=AUTH, timeout=60, json={"model": models[0], **body, "provider": {"data_collection": "nonsense"}})
        check(f"{what}: the setting is read (a wrong value is refused)", bad.status_code == 400)
    # No transcription provider trains on audio today, so `deny` has nothing to turn away. That the
    # endpoint obeys data policies shows in the stricter one: Whisper's provider keeps recordings
    # for a while (it doesn't train on them), and asking for none kept is refused.
    with open(os.path.join(SPEECH, "answer.webm"), "rb") as fh:
        audio = {"model": config.TRANSCRIPTION_MODEL, "input_audio": {"format": "webm", "data": base64.b64encode(fh.read()).decode()}}
    asked = {}
    for name, setting in (("deny", {"data_collection": "deny"}), ("none kept", {"data_collection": "deny", "zdr": True}), ("nonsense", {"data_collection": "nonsense"})):
        r = httpx.post(REAL + "/audio/transcriptions", headers=AUTH, timeout=60, json={**audio, "provider": setting})
        asked[name] = (r.status_code, "" if r.status_code == 200 else str(r.json()["error"]["message"])[:80])
    check("transcription: the setting is read, and data policies are obeyed", [s for s, _ in asked.values()] == [200, 404, 400], asked)


SECTIONS = {"voice": voice, "fallback": fallback, "account": account, "cost": cost, "privacy": privacy}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--only", choices=SECTIONS, action="append")
    args = parser.parse_args()
    if not KEY:
        raise SystemExit("OPENROUTER_API_KEY isn't set")
    account_now = httpx.get(f"{REAL}/key", headers=AUTH).json()["data"]
    print(f"estimated $0.02; the key has ${account_now['limit_remaining'] or 0:.2f} left. {MAIN}, then {FALLBACK}")
    proxy = Proxy()
    for name in args.only or SECTIONS:
        print(f"\n{name}")
        SECTIONS[name](proxy)
    spent = httpx.get(f"{REAL}/key", headers=AUTH).json()["data"]["usage"] - account_now["usage"]
    print(f"\n{sum(results)}/{len(results)} passed, ${spent:.4f} spent so far (billing lags a little)")
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
