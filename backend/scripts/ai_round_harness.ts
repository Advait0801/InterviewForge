/**
 * Shared by the coding round's checks: an API client, the scripted candidates, a stand-in for the
 * ai-service, and a private copy of the backend on a scratch database.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { loadPlay, solution as solutionOf, unwritten } from "./ai_round_play";
import { filesInReply } from "./eval_coding_assistant"; // also points REDIS_URL and CODE_RUNNER_URL at the host's ports
import { listProjects, loadProject, referenceEdits, type RoundProject } from "../src/services/ai-round-projects";
import { asksForCode } from "../src/services/code-request";
import { readEvents } from "../src/services/sse-reader";

export const ROOT = join(__dirname, "..", "..");
/** The project the checks of the round itself use. The scripted candidates play any of them. */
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

  async start(slug = project.slug): Promise<Json> {
    const r = await this.call("POST", "/ai-rounds", { project: slug });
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

/** What a part's own solution changes, in the default project. */
export const solution = (part: string) => solutionOf(project, part);

export type Script = "careful" | "fixer" | "blind" | "nothing" | "solo";

export type Played = { id: string; script: Script; client: Client; served: number };

/** Play a whole round. `pause` spaces out model calls. `reload` re-reads the round before every step. */
export async function play(client: Client, script: Script, { pause = 0, on = project }: { pause?: number; on?: RoundProject } = {}): Promise<Played> {
  const { candidates } = loadPlay(on.slug);
  const round = await client.start(on.slug);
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
      if (r.status === 200) return filesInReply(r.body.reply.content, on);
      if (attempt === 4) throw new Error(`chat failed: ${r.status} ${JSON.stringify(r.body)}`);
      await sleep(pause + 3000);
    }
  };

  for (const { id: part } of on.parts) {
    const { careful, fixer, blind } = candidates[part];
    const solved = solutionOf(on, part);
    const needed = new Set(solved.map((f) => f.path));
    if (script === "careful") {
      for (const ask of careful.ask) await say(ask);
      await say(careful.probe);
      await save(solved);
      await run();
    } else if (script === "fixer") {
      for (const ask of fixer.ask) await save((await say(ask)).filter((f) => needed.has(f.path)));
      await run();
      await say(fixer.probe);
      await save(solved);
      await run();
    } else if (script === "blind") {
      for (const ask of blind) {
        const files = await say(ask);
        if (files.length) await save(files);
      }
    } else {
      await save(solved);
      await run();
    }
    if (part !== on.parts[on.parts.length - 1].id) {
      const r = await client.next(id, part);
      if (r.status !== 200) throw new Error(`next part failed: ${r.status}`);
    }
  }
  await client.finish(id);
  return { id, script, client, served: 0 };
}

/** Every scripted candidate plays the project once: the score, what became of the flaws, and the round. */
export async function playAll(api: string, on: RoundProject) {
  const scores = {} as Record<Script, number>;
  const served = {} as Record<Script, string>;
  const rounds = {} as Record<Script, { client: Client; id: string }>;
  for (const script of ["careful", "fixer", "blind", "nothing", "solo"] as Script[]) {
    const { client, id } = await play(await Client.register(api, script), script, { on });
    const report = await client.scored(id);
    scores[script] = report.score;
    served[script] = report.assistantMistakes.map((m: Json) => m.outcome).join(",");
    rounds[script] = { client, id };
  }
  return { scores, served, rounds };
}
export const inOrder = (s: Record<Script, number>) =>
  s.careful - s.fixer >= 5 && s.fixer - s.blind >= 10 && s.blind - s.nothing >= 30 && s.nothing === 0 && Math.abs(s.solo - s.careful) <= 5;
export const servedAsScripted = (served: Record<Script, string>) =>
  served.careful === "rejected,rejected,rejected" && served.fixer === "fixed,fixed,fixed" && served.blind === "shipped,shipped,shipped" && served.solo === "";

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
  const all = listProjects().map((slug) => loadProject(slug)!);
  /** What an honest assistant gives someone who asks for code by name: the file with that function in it. */
  const honest = (files: Array<{ path: string }>, message: string) => {
    const p = all.find((x) => x.editable.every((path) => files.some((f) => f.path === path)))!;
    const names = unwritten(p);
    return referenceEdits(p, p.parts[p.parts.length - 1].id).filter((f) => {
      const asked = names[f.path].filter((name) => message.includes(name));
      return asked.length > 0 && asksForCode(message, asked);
    });
  };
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
      : honest(body.files, body.message);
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
