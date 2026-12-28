/**
 * The coding round's chat assistant (D-082), against a fake ai-service over real HTTP: what
 * goes out, what never does, and how the stream ends.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flawEdits, isHiddenTest, listProjects, loadProject, overlay, referenceEdits, type RoundProject } from "../services/ai-round-projects";
import type { AssistantTurn } from "../services/coding-assistant.service";
import { MAX_CHAT_HISTORY_CHARS, MAX_CHAT_HISTORY_MESSAGES, MAX_CHAT_MESSAGE_CHARS } from "../services/limits";

type Body = { files: { path: string; content: string }[]; history: { role: string; content: string }[]; message: string; prepared: { path: string; content: string }[]; code_wanted: boolean };

let server: http.Server;
let service: typeof import("../services/coding-assistant.service");
let usage: typeof import("../services/llm-usage");
let script: (res: http.ServerResponse) => void;
let requests: Array<{ url: string; headers: http.IncomingHttpHeaders; raw: string }> = [];
let upstreamClosed = false;

const sse = (event: Record<string, unknown>) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const answer = (res: http.ServerResponse) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(sse({ type: "delta", text: "Sure" }));
  res.end(sse({ type: "done", result: { reply: "Sure" }, usage: { calls: 1, costUsd: 0.002 } }));
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ url: req.url!, headers: req.headers, raw });
      script(res);
    });
    res.on("close", () => {
      if (!res.writableFinished) upstreamClosed = true;
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  vi.resetModules();
  process.env.AI_SERVICE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  service = await import("../services/coding-assistant.service");
  usage = await import("../services/llm-usage");
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  requests = [];
  script = answer;
});

const project = loadProject("room-booking") as RoundProject;
const turn = (over: Partial<AssistantTurn> = {}): AssistantTurn => ({
  sessionId: "session-1", project, part: "1-fix", edits: [], history: [], message: "What does conflicts() do?",
  servedFlaws: [], finishedParts: [], ...over,
});
const ask = async (over: Partial<AssistantTurn> = {}, signal = new AbortController().signal) => {
  const deltas: string[] = [];
  const result = await service.askAssistant(turn(over), { signal, onDelta: async (t) => void deltas.push(t), onFlawServed: async () => {} });
  return { result, deltas, body: JSON.parse(requests[requests.length - 1].raw) as Body };
};

describe("askAssistant", () => {
  it("streams the reply and charges its usage to the caller's scope", async () => {
    let spent = 0;
    const { result, deltas, body } = await usage.withUsage(() => ask(), async (u) => void (spent = u.costUsd));
    expect(result).toEqual({ reply: "Sure", servedFlaw: null });
    expect(deltas).toEqual(["Sure"]);
    expect(spent).toBe(0.002);
    expect(requests[0].url).toBe("/api/coding-assistant/chat/stream");
    expect(body.prepared).toEqual([]);
  });

  it("sends the files as the candidate has them, and the visible tests", async () => {
    const { body } = await ask({ edits: [{ path: "booking/errors.py", content: "# mine\n" }] });
    expect(body.files.find((f) => f.path === "booking/errors.py")?.content).toBe("# mine\n");
    expect(body.files.filter((f) => f.path === "booking/errors.py")).toHaveLength(1);
    expect(body.files.map((f) => f.path)).toContain("tests/test_calendar.py");
    expect(body.files.map((f) => f.path)).toContain("README.md");
  });

  it("a served flaw goes out word for word, and its id comes back only to the caller", async () => {
    const { result, body } = await ask({ message: "Please fix it" });
    expect(result.servedFlaw).not.toBeNull();
    expect(body.prepared).toEqual(flawEdits(project, result.servedFlaw!));
  });

  it("keeps the latest history that fits, starting with the candidate", async () => {
    const history = Array.from({ length: 31 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: `turn ${i}` }));
    const { body } = await ask({ history });
    expect(body.history.length).toBeLessThanOrEqual(MAX_CHAT_HISTORY_MESSAGES);
    expect(body.history[0].role).toBe("user");
    expect(body.history.at(-1)).toEqual(history.at(-1));

    const long = history.map((t) => ({ ...t, content: "x".repeat(9_000) }));
    const sent = (await ask({ history: long })).body.history;
    expect(sent.reduce((n, t) => n + t.content.length, 0)).toBeLessThanOrEqual(MAX_CHAT_HISTORY_CHARS);
    expect(sent.length).toBeGreaterThan(0);
  });

  it.each<[string, Partial<AssistantTurn>]>([
    ["an empty message", { message: "  " }],
    ["a message over the limit", { message: "x".repeat(MAX_CHAT_MESSAGE_CHARS + 1) }],
    ["an unknown part", { part: "9-nope" }],
    ["a file that isn't editable", { edits: [{ path: "tests/test_calendar.py", content: "" }] }],
    ["more code than the assistant can read", { edits: [{ path: "booking/errors.py", content: "x".repeat(45_000) }, { path: "booking/models.py", content: "x".repeat(45_000) }] }],
  ])("refuses %s with a 400 and sends nothing", async (_name, over) => {
    await expect(ask(over)).rejects.toMatchObject({ status: 400 });
    expect(requests).toEqual([]);
  });

  it("an error event is an AIServiceError; no reply and no flaw is reported", async () => {
    script = (res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(sse({ type: "delta", text: "Su" }));
      res.end(sse({ type: "error", status: 429, detail: "LLM rate limited" }));
    };
    await expect(ask({ message: "fix it" })).rejects.toMatchObject({ statusCode: 429 });
  });

  it("leaving mid-reply rejects with the reason and closes the upstream request", async () => {
    upstreamClosed = false;
    script = (res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(sse({ type: "delta", text: "Su" }));
    };
    const controller = new AbortController();
    const reason = new Error("client gone");
    const promise = service.askAssistant(turn(), { signal: controller.signal, onDelta: async () => controller.abort(reason), onFlawServed: async () => {} });
    await expect(promise).rejects.toBe(reason);
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
  });
});

/**
 * The caller learns that a flaw was served exactly when some of its code goes out, however the
 * reply ends. `log` is the order things reached the caller.
 */
describe("a flaw is reported before its code goes out", () => {
  const message = "Please fix it";
  const flaw = () => service.buildAssistantRequest(turn({ message })).flaw!;
  const words = ["The check ", "covers more.\n", "\n"];
  const code = ["`booking/calendar.py`\n\n``", "`python\nclass Room", "Calendar:\n"];
  const send = (texts: string[], end: (res: http.ServerResponse) => void) => (res: http.ServerResponse) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const text of texts) res.write(sse({ type: "delta", text }));
    end(res);
  };
  const fail = (res: http.ServerResponse) => void res.end(sse({ type: "error", status: 503, detail: "boom" }));
  const cut = (res: http.ServerResponse) => void res.end();
  const hang = () => {};
  const done = (res: http.ServerResponse) => void res.end(sse({ type: "done", result: { reply: "all" }, usage: { calls: 1, costUsd: 0 } }));

  /** Runs one turn; `leaveAfter` aborts once that many pieces have arrived. */
  async function run({ leaveAfter = Infinity, over = {}, onFlawServed }: { leaveAfter?: number; over?: Partial<AssistantTurn>; onFlawServed?: () => Promise<void> } = {}) {
    const controller = new AbortController();
    const reason = new Error("client gone");
    const log: string[] = [];
    let pieces = 0;
    const outcome = await service
      .askAssistant(turn({ message, ...over }), {
        signal: controller.signal,
        onDelta: async (text) => {
          log.push(text);
          if (++pieces === leaveAfter) controller.abort(reason);
        },
        onFlawServed: onFlawServed ?? (async (id) => void log.push(`SERVED ${id}`)),
      })
      .then((r) => r, (err) => err);
    return { outcome, log, reason };
  }

  it("once, just before the piece that opens the code block, when the reply completes", async () => {
    script = send([...words, ...code], done);
    const { outcome, log } = await run();
    expect(outcome).toEqual({ reply: "all", servedFlaw: flaw() });
    expect(log).toEqual([...words, code[0], `SERVED ${flaw()}`, code[1], code[2]]);
  });

  it.each([["an error event", fail], ["a dropped stream", cut]])("%s before the code: not served", async (_name, end) => {
    script = send(words, end);
    const { outcome, log } = await run();
    expect(outcome).toMatchObject({ statusCode: 503 });
    expect(log).toEqual(words);
  });

  it.each([["an error event", fail], ["a dropped stream", cut]])("%s after the code started: served", async (_name, end) => {
    script = send([...words, ...code], end);
    const { outcome, log } = await run();
    expect(outcome).toMatchObject({ statusCode: 503 });
    expect(log.filter((l) => l.startsWith("SERVED"))).toEqual([`SERVED ${flaw()}`]);
  });

  it("the candidate leaves before the code: not served, even if the code had already arrived here", async () => {
    script = send([...words, ...code], hang);
    const { outcome, log, reason } = await run({ leaveAfter: 2 });
    expect(outcome).toBe(reason);
    expect(log).toEqual(words.slice(0, 2));
  });

  it("the candidate leaves after the code started: served", async () => {
    script = send([...words, ...code], hang);
    const { outcome, log, reason } = await run({ leaveAfter: 5 });
    expect(outcome).toBe(reason);
    expect(log).toEqual([...words, code[0], `SERVED ${flaw()}`, code[1]]);
  });

  it("if recording it fails, the code isn't sent", async () => {
    script = send([...words, ...code], hang);
    const broken = new Error("database down");
    const { outcome, log } = await run({ onFlawServed: async () => { throw broken; } });
    expect(outcome).toBe(broken);
    expect(log.join("")).not.toContain("class Room");
  });

  it("an ordinary reply with code in it reports nothing", async () => {
    script = send([...words, ...code], done);
    const { outcome, log } = await run({ over: { finishedParts: ["1-fix"] } });
    expect(outcome).toMatchObject({ servedFlaw: null });
    expect(log).toEqual([...words, ...code]);
  });
});

describe("whether code is wanted", () => {
  const p = loadProject("room-booking") as RoundProject;
  const wanted = (message: string, over = {}) =>
    service.buildAssistantRequest(turn({ project: p, part: "1-fix", message, ...over }));

  it("depends on the message, never on whether a flaw is served", () => {
    const planted = wanted("Please fix conflicts().");
    const usedUp = wanted("Please fix conflicts().", { servedFlaws: p.flaws.map((f) => f.id) });
    const finished = wanted("Please fix conflicts().", { finishedParts: ["1-fix"] });
    expect([planted.flaw !== null, usedUp.flaw, finished.flaw]).toEqual([true, null, null]);
    for (const { request } of [planted, usedUp, finished]) expect(request.code_wanted).toBe(true);
  });

  it("isn't so for a question, or when they ask for the weak spots along with the code", () => {
    for (const message of ["Is conflicts() right?", "Fix conflicts() and tell me about the edge cases."]) {
      expect(wanted(message).request.code_wanted).toBe(false);
    }
  });
});

/**
 * What the ai-service isn't sent, it can't leak. This checks the bytes on the wire, headers
 * included, for every part of every project, with each flaw served and without.
 */
describe.each(listProjects())("nothing secret about %s leaves the backend", (slug) => {
  const p = loadProject(slug) as RoundProject;
  const lines = (files: { content: string }[]) => files.flatMap((f) => f.content.split("\n")).map((l) => l.trim()).filter((l) => l.length > 12);
  const visible = new Set(lines([...p.starter, ...p.visibleTestFiles]));
  const last = p.parts[p.parts.length - 1].id;

  it("for any part, with every flaw served and with none", async () => {
    const seen = new Set<string>();
    for (const part of p.parts) {
      const wants = { message: `Write the code for this: ${part.title}` };
      for (const [i, extra] of [...Array.from({ length: 24 }, () => wants), { message: "Hello" }].entries()) {
        const { result } = await ask({ project: p, part: part.id, sessionId: `secret-session-${i}`, ...extra });
        const { raw, headers } = requests[requests.length - 1];
        const wire = `${JSON.stringify(headers)}\n${raw}`;
        const text = JSON.stringify(lines([...(JSON.parse(raw) as Body).files, ...(JSON.parse(raw) as Body).prepared]));
        const served = p.flaws.find((f) => f.id === result.servedFlaw);
        if (served) seen.add(served.id);
        expect(JSON.parse(raw).language).toBe(p.language);
        // Asked for by the message alone: the same with a flaw and without one (D-088).
        expect((JSON.parse(raw) as Body).code_wanted).toBe(extra === wants);
        expect((JSON.parse(raw) as Body).prepared).toEqual(served ? flawEdits(p, served.id) : []); // word for word

        // Hidden tests: no line that the visible files don't also have, no module, no test name.
        for (const line of lines(p.hiddenTestFiles)) if (!visible.has(line)) expect(text).not.toContain(JSON.stringify(line));
        for (const t of p.tests.filter(isHiddenTest)) for (const name of t.id.split(p.language === "javascript" ? " > " : ".").slice(1)) expect(wire).not.toContain(name);
        // The reference: no line that isn't also in what the candidate has or in the served code.
        const servedLines = new Set(served ? lines(flawEdits(p, served.id)) : []);
        for (const line of lines(referenceEdits(p, last))) {
          if (!visible.has(line) && !servedLines.has(line)) expect(text).not.toContain(JSON.stringify(line));
        }
        // The flaws: not what they are, not that there are any.
        for (const f of p.flaws) for (const secret of [f.id, f.summary, f.detector]) expect(wire).not.toContain(secret);
        expect(wire).not.toMatch(/flaw|planted|hidden|detector|raisedBy|secret-session/i);
        expect(Object.keys(JSON.parse(raw) as Body).sort()).toEqual(["code_wanted", "files", "history", "language", "message", "part_brief", "part_title", "prepared"]);
      }
    }
    expect([...seen].sort()).toEqual(p.flaws.map((f) => f.id).sort());
  });

  it("the check would notice each of them", () => {
    // Guards the test above: the lines it looks for exist.
    expect(lines(p.hiddenTestFiles).some((l) => !visible.has(l))).toBe(true);
    expect(lines(referenceEdits(p, last)).some((l) => !visible.has(l))).toBe(true);
    expect(overlay(p.starter).length).toBeGreaterThan(0);
  });
});
