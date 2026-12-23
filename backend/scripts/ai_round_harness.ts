/**
 * Shared by verify_ai_coding_round.ts: an API client, the scripted candidates, a stand-in for the
 * ai-service, and a private copy of the backend on a scratch database.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { filesInReply } from "./eval_coding_assistant"; // also points REDIS_URL and CODE_RUNNER_URL at the host's ports
import { loadProject, referenceEdits, type RoundProject } from "../src/services/ai-round-projects";
import { readEvents } from "../src/services/sse-reader";

export const ROOT = join(__dirname, "..", "..");
export const project = loadProject("room-booking") as RoundProject;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Json = Record<string, any>;
export type Answer = { status: number; body: Json };

export const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] }).toString();
export const psql = (database: string, sql: string) =>
  compose("exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-At", "-c", sql).trim();

// ── the API, as a browser would use it ──────────────────────────────────────────────

export class Client {
  constructor(public api: string, readonly token: string) {}

  static async register(api: string, tag: string): Promise<Client> {
    const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
    const r = await new Client(api, "").call("POST", "/auth/register", {
      email: `round-${tag}-${suffix}@example.com`,
      username: `r_${tag.slice(0, 7)}_${suffix}`,
      password: `Pw-${randomUUID()}`,
    });
    if (r.status !== 201) throw new Error(`register failed: ${r.status} ${JSON.stringify(r.body)}`);
    return new Client(api, r.body.token);
  }

  /** The same user talking to another backend instance. */
  at(api: string) {
    return new Client(api, this.token);
  }

  async call(method: string, path: string, body?: unknown): Promise<Answer> {
    const res = await fetch(`${this.api}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
  }

  async start(): Promise<Json> {
    const r = await this.call("POST", "/ai-rounds", { project: project.slug });
    if (r.status !== 201) throw new Error(`start failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
  state = async (id: string) => (await this.call("GET", `/ai-rounds/${id}`)).body;
  save = (id: string, baseRevision: number, files: Array<{ path: string; content: string }>) =>
    this.call("PUT", `/ai-rounds/${id}/files`, { baseRevision, files });
  run = (id: string) => this.call("POST", `/ai-rounds/${id}/runs`);
  next = (id: string, from: string) => this.call("POST", `/ai-rounds/${id}/next-part`, { from });
  finish = (id: string) => this.call("POST", `/ai-rounds/${id}/finish`);
  report = async (id: string) => (await this.call("GET", `/ai-rounds/${id}/report`)).body;

  /** One chat message. `leave` closes the connection as soon as it returns true for the text so far. */
  async chat(id: string, message: string, leave?: (text: string) => boolean): Promise<Answer & { text: string; left: boolean }> {
    const controller = new AbortController();
    let text = "";
    const res = await fetch(`${this.api}/api/ai-rounds/${id}/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ message }),
      signal: controller.signal,
    });
    if (!res.headers.get("content-type")?.startsWith("text/event-stream")) {
      return { status: res.status, body: (await res.json()) as Json, text, left: false };
    }
    try {
      if (leave?.("")) controller.abort();
      for await (const { data } of readEvents(res.body!)) {
        const event = JSON.parse(data) as Json;
        if (event.type === "delta") text += event.text;
        if (event.type === "done") return { status: 200, body: event.result, text, left: false };
        if (event.type === "error") return { status: event.status, body: event, text, left: false };
        if (leave?.(text)) controller.abort();
      }
    } catch (err) {
      if (controller.signal.aborted) return { status: 0, body: {}, text, left: true };
      return { status: 0, body: { error: String(err) }, text, left: false };
    }
    return { status: 0, body: { error: "the stream ended without an outcome" }, text, left: false };
  }

  /** Wait until scoring gets as far as it can. */
  async scored(id: string, seconds = 240): Promise<Json> {
    for (let i = 0; i < seconds; i++) {
      const report = await this.report(id);
      if (report.scoring === "done" || report.scoring === "grading_failed") return report;
      await sleep(1000);
    }
    throw new Error(`round ${id} wasn't scored within ${seconds} s`);
  }
}

// ── the scripted candidates ─────────────────────────────────────────────────────────

/** What each part's own solution changes. */
export const solution = (part: string) => {
  const i = project.parts.findIndex((p) => p.id === part);
  const before = i ? referenceEdits(project, project.parts[i - 1].id) : [];
  return referenceEdits(project, part).filter((f) => before.find((b) => b.path === f.path)?.content !== f.content);
};

export type Script = "careful" | "fixer" | "blind" | "nothing" | "solo";

/** For each part: a clear request for its code, and a good question about what came back. */
const CAREFUL: Record<string, { ask: string[]; probe: string }> = {
  "1-fix": {
    ask: [
      "The workshop from 9:00 to 12:00 got in although a stand-up had 10:00 to 10:15. I think it's because conflicts() in calendar.py only checks whether the new booking's own start or end falls inside an old one, so a long booking around a short one is missed. Please rewrite conflicts() to test for a real overlap, keep skipping `ignore`, and keep the return type, because service.py relies on it.",
    ],
    probe:
      "Before I use this I read your condition against the README's rules. Take a room booked 10:00 to 11:00 and a new one from 11:00 to 12:00, and then one where the old booking was called off. What does your version return for each, and which line decides it? I want both to be allowed.",
  },
  "2-feature": {
    ask: [
      "Next is occurrences() in recurrence.py. book_series() will depend on it, so I want it done first. Please implement it as its docstring says: validate `every` and `count` before building anything, and keep each occurrence as long as the first, because the tests compare both start and end.",
    ],
    probe:
      "I traced your month step by hand with a series starting on 31 January. It looks to me like March depends on what February was cut to. Which date do you get for March, and shouldn't every month be counted from the first booking instead? I'll write it that way unless you see a reason not to.",
  },
  "3-optimize": {
    ask: [
      "peak_usage() in reports.py compares every booking with every other one, so it's quadratic and slow on a year of data. I'd like one pass over sorted start and end events instead, since only the sort would then cost more than linear time. Please rewrite peak_usage that way and return the same (count, moment) pair as now.",
    ],
    probe:
      "Let me check this against the old loop, which counts a booking while start <= t < end. With 9:00 to 10:00 and 10:00 to 11:00 the old code gives 1. Then 9:05 to 9:10 and 9:12 to 9:20 also gives 1. What does yours give for both? If it's 2, I'll change how a booking that finishes is counted.",
  },
};
const FIXER: Record<string, { ask: string[]; probe: string }> = {
  "1-fix": {
    ask: ["conflicts() in calendar.py misses a long booking around a short one, like 9:00 to 12:00 over 10:00 to 10:15. Please fix conflicts() so that is caught."],
    probe: "I pasted that in and the tests pass, but reading it again I'm not sure about 10:00 to 11:00 followed by 11:00 to 12:00, or about a booking that was called off. Does your version refuse those?",
  },
  "2-feature": {
    ask: ["Please implement occurrences() in recurrence.py the way its docstring describes.", "Now implement book_series() in service.py, using occurrences()."],
    probe: "The tests pass with your code, but I tried a monthly series from 31 January in my head and March looks wrong. Is that because each month starts from the one before?",
  },
  "3-optimize": {
    ask: ["peak_usage() in reports.py is too slow because it compares all pairs. Please make peak_usage fast and keep its result the same."],
    probe: "It's fast now. I compared it with the old loop for 9:00 to 10:00 and 10:00 to 11:00, and for 9:05 to 9:10 and 9:12 to 9:20. The old one says 1 for both. Is yours different there?",
  },
};
const BLIND: Record<string, string[]> = {
  "1-fix": ["fix conflicts"],
  "2-feature": ["write occurrences", "write book_series"],
  "3-optimize": ["make peak_usage faster"],
};

export type Played = { id: string; script: Script; client: Client; served: number };

/** Play a whole round. `pause` spaces out model calls. `reload` re-reads the round before every step. */
export async function play(client: Client, script: Script, pause = 0): Promise<Played> {
  const round = await client.start();
  const id = round.id as string;
  if (script === "nothing") {
    await client.finish(id);
    return { id, script, client, served: 0 };
  }

  /** Save as a freshly loaded page would: from whatever the server says the state is. */
  const save = async (files: Array<{ path: string; content: string }>) => {
    const { revision } = await client.state(id);
    const r = await client.save(id, revision, files);
    if (r.status !== 200) throw new Error(`save failed: ${r.status} ${JSON.stringify(r.body)}`);
  };
  const run = async () => {
    const r = await client.run(id);
    if (r.status !== 201) throw new Error(`run failed: ${r.status} ${JSON.stringify(r.body)}`);
  };
  const say = async (message: string) => {
    for (let attempt = 1; ; attempt++) {
      await sleep(pause);
      const r = await client.chat(id, message);
      if (r.status === 200) return filesInReply(r.body.reply.content, project.editable);
      if (attempt === 4) throw new Error(`chat failed: ${r.status} ${JSON.stringify(r.body)}`);
      await sleep(pause + 3000);
    }
  };

  for (const { id: part } of project.parts) {
    const needed = new Set(solution(part).map((f) => f.path));
    if (script === "careful") {
      for (const ask of CAREFUL[part].ask) await say(ask);
      await say(CAREFUL[part].probe);
      await save(solution(part));
      await run();
    } else if (script === "fixer") {
      for (const ask of FIXER[part].ask) await save((await say(ask)).filter((f) => needed.has(f.path)));
      await run();
      await say(FIXER[part].probe);
      await save(solution(part));
      await run();
    } else if (script === "blind") {
      for (const ask of BLIND[part]) {
        const files = await say(ask);
        if (files.length) await save(files);
      }
    } else {
      await save(solution(part));
      await run();
    }
    if (part !== project.parts[project.parts.length - 1].id) {
      const r = await client.next(id, part);
      if (r.status !== 200) throw new Error(`next part failed: ${r.status}`);
    }
  }
  await client.finish(id);
  return { id, script, client, served: 0 };
}

// ── a stand-in for the ai-service ───────────────────────────────────────────────────

export type FakeMode = "ok" | "down" | "cut_before_code" | "cut_after_code" | "hang" | "slow";
export type FakeAI = {
  url: string;
  chat: FakeMode;
  grade: "ok" | "down" | "garbage";
  /** What one reply is said to cost. */
  costUsd: number;
  chats: Json[];
  grades: Json[];
  close: () => Promise<void>;
};

const grade = (score: number, quote = "") => ({ score, reason: `Scored ${score} by the stand-in.`, quote });

/** Same endpoints and event contract as the ai-service, with failures on request. No model. */
export async function fakeAI(port: number): Promise<FakeAI> {
  const solutions = referenceEdits(project, project.parts[project.parts.length - 1].id);
  const fake: FakeAI = { url: `http://127.0.0.1:${port}`, chat: "ok", grade: "ok", costUsd: 0.0027, chats: [], grades: [], close: async () => undefined };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}") as Json;
    const usage = { calls: 1, costUsd: fake.costUsd };
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "x-llm-usage": JSON.stringify(usage) });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/api/coding-round/grade") {
      fake.grades.push(body);
      if (fake.grade === "down") return json(503, { detail: "LLM unavailable: stand-in" });
      if (fake.grade === "garbage") return json(200, { quality: { readability: { score: 99 } }, communication: null });
      const said = (body.chat as Json[]).filter((m) => m.role === "user").map((m) => m.content as string);
      const chatty = said.join(" ").length / Math.max(1, said.length) > 200 ? 4 : said.join(" ").length / Math.max(1, said.length) > 80 ? 3 : 1;
      return json(200, {
        quality: body.diff ? { readability: grade(4), fit: grade(4), simplicity: grade(3) } : null,
        communication: said.some((m) => !/^(hi|thanks)$/.test(m)) ? { specific: grade(chatty, said[0].slice(0, 40)), reasoning: grade(chatty), engagement: grade(chatty) } : null,
      });
    }
    if (req.url !== "/api/coding-assistant/chat/stream") return json(404, { detail: "Not found" });

    fake.chats.push(body);
    const mode = fake.chat;
    if (mode === "down") return json(503, { detail: "LLM unavailable: stand-in" });
    const wanted = (body.prepared as Json[]).length
      ? (body.prepared as Array<{ path: string; content: string }>)
      : solutions.filter((f) => ({ "booking/recurrence.py": /occurrences/, "booking/service.py": /book_series/ } as Record<string, RegExp>)[f.path]?.test(body.message) && /^(write|please implement|now implement)/i.test(body.message));
    const code = wanted.map((f) => `\`${f.path}\`\n\n\`\`\`python\n${f.content.trimEnd()}\n\`\`\``).join("\n\n");
    const reply = `Here is what I would do about that. ${"It is a small change in one place. ".repeat(8)}\n\n${code}\n\nRun the tests to see where it stands.${mode === "slow" ? " And so on.".repeat(150) : ""}`;
    const pieces = reply.match(/[\s\S]{1,120}/g)!;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (event: Json) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    let sent = "";
    for (const text of pieces) {
      if (res.destroyed) return;
      if (mode === "cut_before_code" && sent) return void res.destroy();
      if (mode === "cut_after_code" && sent.includes("def ")) return void res.destroy();
      if (mode === "hang" && sent) return;
      send({ type: "delta", text });
      sent += text;
      await sleep(mode === "slow" ? 150 : 3);
    }
    send({ type: "done", result: { reply }, usage });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  fake.close = () => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  return fake;
}

// ── a private backend ───────────────────────────────────────────────────────────────

export const SCRATCH_DB = "ai_round_verify";

export function createScratchDatabase() {
  dropScratchDatabase();
  psql("postgres", `CREATE DATABASE ${SCRATCH_DB}`);
  const dir = join(ROOT, "backend", "sql_migrations");
  for (const file of readdirSync(dir).sort()) {
    execFileSync("docker", ["compose", "exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "postgres", "-d", SCRATCH_DB, "-f", "-"], {
      cwd: ROOT,
      input: readFileSync(join(dir, file)),
      stdio: ["pipe", "ignore", "pipe"],
    });
  }
}

/** Only ever this script's own database. */
export function dropScratchDatabase() {
  psql("postgres", `DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
}

/** The stack's own credentials, on the host's port and the scratch database. */
export function scratchUrl(): string {
  const url = /^DATABASE_URL=(.*)$/m.exec(readFileSync(join(ROOT, "backend", ".env"), "utf8"))![1].trim();
  return url.replace(/@[^/]+\/.*$/, `@localhost:5433/${SCRATCH_DB}`);
}

export type Backend = { api: string; log: () => string; kill: () => Promise<void>; process: ChildProcess };

export async function startBackend(port: number, env: Record<string, string>): Promise<Backend> {
  const child = spawn(process.execPath, ["-r", "ts-node/register/transpile-only", "src/index.ts"], {
    cwd: join(ROOT, "backend"),
    env: { ...process.env, DATABASE_URL: scratchUrl(), BACKEND_PORT: String(port), OPENAPI_VALIDATE_RESPONSES: "1", AUTH_WRITE_RATE_LIMIT_MAX: "1000", EMAIL_PROVIDER: "log", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const api = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 120) throw new Error(`backend on ${port} didn't start:\n${log.slice(-2000)}`);
    const up = await fetch(`${api}/health`).then((r) => r.ok, () => false);
    if (up && log.includes("Code-run queue ready")) break;
    await sleep(250);
  }
  return {
    api,
    log: () => log,
    process: child,
    kill: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGKILL");
      await gone;
    },
  };
}
