/**
 * The coding round's endpoints (D-083), over HTTP, with the repository in memory and the
 * code-runner and ai-service replaced. Every response is checked against the OpenAPI spec.
 *
 * Privacy is a canary test, as for sharing (D-071): a project's private fields and a round's
 * server-side ones carry the string CANARY, and no response may contain it, in the active state,
 * the chat stream, the report or the replay.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OTHER_USER_ID, serve, tokenFor, type TestServer } from "./helpers/harness";

const CANARY = "CANARY";
const hoisted = vi.hoisted(() => ({
  rounds: null as unknown as ReturnType<typeof import("./helpers/fake-rounds").fakeRounds>,
  canaries: false,
  /** Tests that fail, by name. */
  failing: new Set<string>(),
  runner: "ok" as "ok" | "down",
  runs: [] as string[][],
  assistant: null as unknown as (request: any, options: any) => Promise<string>,
  requests: [] as any[],
  grade: null as unknown as () => Promise<any>,
  graded: [] as any[],
}));

vi.mock("../repositories/ai-rounds.repository", async () => {
  hoisted.rounds = (await import("./helpers/fake-rounds")).fakeRounds();
  return hoisted.rounds.repo;
});
vi.mock("../db", () => ({
  // Token checks go to the database; transactions only group calls here.
  query: async () => ({ rows: [{ token_version: 0 }], rowCount: 1 }),
  withTransaction: async (fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("../services/run-queue", async (original) => ({
  ...(await original<object>()),
  runProjectQueued: async (request: { tests: string[]; detail: boolean }) => {
    const { CodeRunnerUnreachableError } = await import("../services/code-runner.client");
    if (hoisted.runner === "down") throw new CodeRunnerUnreachableError("down");
    hoisted.runs.push(request.tests);
    const tests = request.tests.map((name) => ({ name, passed: !hoisted.failing.has(name), ...(request.detail ? { output: "o\u0000k \ud83d" } : {}) }));
    return { passed: tests.every((t) => t.passed), stopped: "done", tests };
  },
}));
vi.mock("../services/ai.service", async (original) => ({
  ...(await original<object>()),
  streamAssistantReply: (request: unknown, options: unknown) => {
    hoisted.requests.push(request);
    return hoisted.assistant(request, options);
  },
  gradeCodingRound: (request: unknown) => {
    hoisted.graded.push(request);
    return hoisted.grade();
  },
}));
vi.mock("../services/ai-round-projects", async (original) => {
  const real = await original<typeof import("../services/ai-round-projects")>();
  return {
    ...real,
    loadProject: (slug: string) => {
      const p = real.loadProject(slug);
      if (!p || !hoisted.canaries) return p;
      // Descriptions of served flaws are meant to be shown once the round is over.
      return {
        ...p,
        internal: CANARY,
        parts: p.parts.map((x) => ({ ...x, internal: CANARY })),
        tests: [...p.tests.map((t) => ({ ...t, internal: CANARY })), { id: `hidden_tests.${CANARY}.T.t`, part: "1-fix" }],
        hiddenTestFiles: p.hiddenTestFiles.map((f) => ({ ...f, content: CANARY })),
        flaws: p.flaws.map((f) => ({ ...f, detector: `${CANARY}-detector`, raisedBy: [...f.raisedBy, `${CANARY}-raised`], rule: { file: CANARY, text: CANARY }, internal: CANARY })),
      };
    },
  };
});

import { AIServiceError } from "../services/ai.service";
import { flawEdits, isHiddenTest, listProjects, loadProject, referenceEdits, type RoundProject } from "../services/ai-round-projects";
import { recordUsage } from "../services/llm-usage";

const project = loadProject("room-booking") as RoundProject;
const solved = referenceEdits(project, "3-optimize");
const ASK = "Please fix conflicts().";
const START_FAILING = project.tests.filter((t) => t.failsAtStart).map((t) => t.id);
let server: TestServer;

const reply = (text = "Sure.") => async (request: any, { onDelta }: any) => {
  const code = request.prepared.map((f: any) => `\`${f.path}\`\n\n\`\`\`python\n${f.content}\`\`\`\n`).join("");
  const whole = `${text}\n\n${code}`;
  for (const piece of [`${text}\n\n`, code].filter(Boolean)) await onDelta(piece);
  recordUsage({ calls: 1, costUsd: 0.003 });
  return whole;
};
const grades = () => {
  const g = (quote = "") => ({ score: 3, reason: "Fine.", quote });
  return {
    quality: { readability: g(), fit: g(), simplicity: g() },
    communication: { specific: g(ASK), reasoning: g(), engagement: g() },
  };
};

beforeAll(async () => {
  server = await serve("/api/ai-rounds", (await import("../routes/ai-rounds.routes")).default);
});
afterAll(() => server.close());
beforeEach(() => {
  hoisted.rounds.rounds.clear();
  Object.assign(hoisted, { canaries: false, failing: new Set(START_FAILING), runner: "ok", runs: [], requests: [], graded: [], assistant: reply(), grade: async () => grades() });
});

const call = (method: string, path: string, body?: unknown, token?: string) =>
  server.request(method, `/api/ai-rounds${path}`, { body, ...(token ? { token } : {}) });
const start = async () => (await call("POST", "", { project: "room-booking" })).body as Record<string, any>;
const save = (id: string, baseRevision: number, files = solved) => call("PUT", `/${id}/files`, { baseRevision, files });
const chat = (id: string, message = ASK) => call("POST", `/${id}/chat/stream`, { message });
const last = (r: { events?: Record<string, any>[] }) => r.events![r.events!.length - 1];
const settled = async (id: string) => vi.waitFor(async () => {
  const report = (await call("GET", `/${id}/report`)).body;
  expect(["done", "grading_failed"]).toContain(report.scoring);
  return report;
});
const expire = (id: string, seconds: number) => (hoisted.rounds.get(id).row.ends_at = new Date(Date.now() - seconds * 1000));

describe("who can use a round", () => {
  it("needs a signed-in user, and is a 404 for anyone but its owner", async () => {
    const { id } = await start();
    const all: Array<[string, string, unknown?]> = [
      ["GET", `/${id}`], ["PUT", `/${id}/files`, { baseRevision: 0, files: solved }], ["POST", `/${id}/runs`], ["POST", `/${id}/chat/stream`, { message: "hi" }],
      ["POST", `/${id}/next-part`, { from: "1-fix" }], ["POST", `/${id}/finish`], ["GET", `/${id}/report`], ["POST", `/${id}/report/retry`], ["GET", `/${id}/replay`],
    ];
    for (const [method, path, body] of all) {
      expect((await call(method, path, body, tokenFor(OTHER_USER_ID))).status, `${method} ${path}`).toBe(404);
      expect((await server.request(method, `/api/ai-rounds${path}`, { body, token: null })).status).toBe(401);
      expect((await call(method, path.replace(id, "nope"), body)).status).toBe(400);
    }
    expect(hoisted.rounds.get(id).row.status).toBe("active");
  });

  it("allows one active round, and says which it is", async () => {
    const { id } = await start();
    const again = await call("POST", "", { project: "room-booking" });
    expect(again).toMatchObject({ status: 409, body: { code: "round_active", roundId: id } });
    expect((await call("POST", "", { project: "nope" })).status).toBe(404);
    expect((await call("POST", "", {})).status).toBe(400);
  });
});

describe("how many rounds a user can start", () => {
  const endAll = (startedHoursAgo?: number) => {
    for (const r of hoisted.rounds.rounds.values()) {
      if (r.row.status === "active") Object.assign(r.row, { status: "finished", scoring: "done", finished_at: new Date(), finish_reason: "time_up" });
      if (startedHoursAgo !== undefined) r.row.started_at = new Date(Date.now() - startedHoursAgo * 3_600_000);
    }
  };
  const begin = (token?: string) => call("POST", "", { project: "room-booking" }, token);

  it("is ten in a day, however they ended; then it says when the next one can start", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await begin()).status).toBe(201);
      endAll();
    }
    const refused = await begin();
    expect(refused).toMatchObject({ status: 429, body: { code: "round_limit", error: "You can start 10 rounds in 24 hours. You can start the next one in 24 hours." } });
    expect(refused.body.retryAfterSeconds).toBeGreaterThan(86_300);
    expect(hoisted.rounds.rounds.size).toBe(10);
    // Someone else isn't affected, and the user isn't once a round is a day old.
    expect((await begin(tokenFor(OTHER_USER_ID))).status).toBe(201);
    endAll(23.5);
    expect((await begin()).body.error).toMatch(/in (?:30|31) minutes\.$/);
    endAll(24.1);
    expect((await begin()).status).toBe(201);
  });

  it("points to the round in progress first", async () => {
    vi.stubEnv("AI_ROUND_DAILY_LIMIT", "1");
    const { id } = await start();
    expect(await begin()).toMatchObject({ status: 409, body: { code: "round_active", roundId: id } });
    endAll();
    expect((await begin()).status).toBe(429);
    vi.unstubAllEnvs();
  });
});

describe("saving, runs and parts", () => {
  it("refuses a save based on an older revision, and tells which is current", async () => {
    const { id } = await start();
    expect((await save(id, 0)).body).toEqual({ revision: 1 });
    expect(await save(id, 0, [{ path: "booking/errors.py", content: "# old tab" }])).toMatchObject({ status: 409, body: { code: "stale_revision", revision: 1 } });
    expect((await save(id, 1)).body).toEqual({ revision: 1 }); // nothing changed
  });

  it.each([
    ["a test file", [{ path: "tests/test_calendar.py", content: "" }]],
    ["the same file twice", [{ path: "booking/errors.py", content: "a" }, { path: "booking/errors.py", content: "b" }]],
    ["a NUL", [{ path: "booking/errors.py", content: "\u0000" }]],
  ])("refuses %s", async (_name, files) => {
    const { id } = await start();
    expect((await save(id, 0, files)).status).toBe(400);
    expect(hoisted.rounds.get(id).files).toEqual([]);
  });

  it("runs the visible tests of the parts reached so far, and keeps output for the latest run only", async () => {
    const { id } = await start();
    const first = await call("POST", `/${id}/runs`);
    expect(first.status).toBe(201);
    expect(new Set(first.body.run.tests.map((t: any) => t.part))).toEqual(new Set(["1-fix"]));
    expect(first.body.run.tests[0].output).toBe("o\uFFFDk \uFFFD");
    await call("POST", `/${id}/next-part`, { from: "1-fix" });
    const second = await call("POST", `/${id}/runs`);
    expect(new Set(second.body.run.tests.map((t: any) => t.part))).toEqual(new Set(["1-fix", "2-feature"]));
    expect(hoisted.rounds.get(id).runs.map((r) => r.detail !== null)).toEqual([false, true]);
    expect(hoisted.runs.flat().some((t) => t.startsWith("hidden"))).toBe(false);
  });

  it("moves on once per click", async () => {
    const { id } = await start();
    expect((await call("POST", `/${id}/next-part`, { from: "1-fix" })).body.currentPart).toBe("2-feature");
    expect(await call("POST", `/${id}/next-part`, { from: "1-fix" })).toMatchObject({ status: 409, body: { code: "part_changed", currentPart: "2-feature" } });
    await call("POST", `/${id}/next-part`, { from: "2-feature" });
    expect((await call("POST", `/${id}/next-part`, { from: "3-optimize" })).body.code).toBe("last_part");
  });

  it("a runner that's down is a retryable 503 and stores nothing", async () => {
    const { id } = await start();
    hoisted.runner = "down";
    expect(await call("POST", `/${id}/runs`)).toMatchObject({ status: 503, body: { retryable: true } });
    expect(hoisted.rounds.get(id).runs).toEqual([]);
  });
});

describe("chat", () => {
  it("streams a reply and stores both messages", async () => {
    const { id } = await start();
    const r = await chat(id, "What does find_room do?");
    expect(r.events!.map((e) => e.type)).toEqual(["delta", "done"]);
    expect(last(r).result).toMatchObject({ question: { content: "What does find_room do?" }, reply: { role: "assistant" } });
    const page = (await call("GET", `/${id}`)).body;
    expect(page.messages).toHaveLength(2);
    expect(page.chat).toEqual({ busy: false, closed: null });
    expect(hoisted.rounds.get(id).row.llm_cost_usd).toBe(0.003);
  });

  it("records a flaw before its code goes out, and keeps it if the reply then fails", async () => {
    const { id } = await start();
    let recordedWhenSent: number | null = null;
    hoisted.assistant = async (request, { onDelta }) => {
      await onDelta("Here.\n\n");
      expect(hoisted.rounds.get(id).flaws).toHaveLength(0);
      const deliver = onDelta(`\`\`\`python\n${request.prepared[0].content}`);
      await deliver;
      recordedWhenSent = hoisted.rounds.get(id).flaws.length;
      throw new AIServiceError(503, "gone");
    };
    expect(last(await chat(id))).toMatchObject({ type: "error", status: 503, retryable: true });
    expect(recordedWhenSent).toBe(1);
    expect(hoisted.rounds.get(id).messages).toEqual([]);
    expect((await call("GET", `/${id}`)).body.chat.busy).toBe(false);

    // One per part: the next reply is an honest one.
    hoisted.assistant = reply();
    await chat(id);
    expect(hoisted.requests[1].prepared).toEqual([]);
  });

  it("doesn't send a flaw's code when it can't be recorded", async () => {
    const { id } = await start();
    const insertFlaw = vi.spyOn(hoisted.rounds.repo, "insertFlaw").mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }));
    const r = await chat(id);
    insertFlaw.mockRestore();
    expect(last(r)).toMatchObject({ type: "error", status: 503, retryable: true });
    expect(JSON.stringify(r.events)).not.toContain("```");
  });

  it("runs the part's tests on the current files before a reply that could carry a flaw, once per version", async () => {
    const { id } = await start();
    await chat(id, "What does find_room do?");
    expect(hoisted.runs).toHaveLength(0);
    hoisted.failing.clear(); // the part works now
    await save(id, 0);
    await chat(id);
    expect(hoisted.requests[1].prepared).toEqual([]);
    expect(hoisted.runs).toHaveLength(1);
    expect(hoisted.runs[0].every((t) => project.tests.find((x) => x.id === t)!.part === "1-fix")).toBe(true);
    await chat(id, "Please rewrite conflicts()");
    expect(hoisted.runs).toHaveLength(1);
    expect((await call("GET", `/${id}`)).body.lastRun).toBeNull(); // the server's own run isn't shown
  });

  it("a project near the size limit gets the same answer whether or not a flaw would have been added", async () => {
    const limit = 80_000;
    const others = [...project.starter, ...project.visibleTestFiles].filter((f) => !["booking/policy.py", "booking/errors.py"].includes(f.path));
    const rest = others.reduce((n, f) => n + f.content.length, 0);
    const sized = (total: number) => [
      { path: "booking/policy.py", content: "#".repeat(45_000) },
      { path: "booking/errors.py", content: "#".repeat(total - rest - 45_000) },
    ];
    const answers = async (total: number) => {
      const { id } = await start();
      await save(id, 0, sized(total));
      const seen = hoisted.requests.length;
      const asked = await chat(id, ASK);
      const flaw = hoisted.rounds.get(id).flaws.length;
      const plain = await chat(id, "What does find_room do?");
      await call("POST", `/${id}/finish`);
      return { asked: asked.status, plain: plain.status, flaw, prepared: hoisted.requests[seen]?.prepared.length };
    };
    expect(await answers(limit)).toEqual({ asked: 200, plain: 200, flaw: 0, prepared: 0 });
    expect(await answers(limit - 100)).toEqual({ asked: 200, plain: 200, flaw: 0, prepared: 0 });
    expect(await answers(limit - 10_000)).toEqual({ asked: 200, plain: 200, flaw: 1, prepared: 1 });
    expect(await answers(limit + 1)).toEqual({ asked: 400, plain: 400, flaw: 0, prepared: undefined });
  });

  it("the server's own test run is stored under the round's lock, and not once the round has ended", async () => {
    const { id } = await start();
    const { repo } = hoisted.rounds;
    const order: string[] = [];
    const lock = vi.spyOn(repo, "lockRound").mockImplementation(async (_tx, round) => {
      order.push("lock");
      return repo.findOwnRound(round, hoisted.rounds.get(round).row.user_id, 30);
    });
    const insert = vi.spyOn(repo, "insertRun");
    await chat(id);
    // snapshot, the check run, the flaw, the messages
    expect(order).toHaveLength(4);
    expect(insert).toHaveBeenCalledTimes(1);

    // Ends while the tests run: the check run is dropped, and the reply says the round is over.
    await call("POST", `/${id}/finish`);
    const second = await start();
    insert.mockClear();
    lock.mockRestore();
    const listRuns = vi.spyOn(repo, "listRuns").mockImplementationOnce(async (round) => {
      hoisted.rounds.get(round).row.status = "finished";
      return [];
    });
    const late = last(await chat(second.id));
    expect(insert).not.toHaveBeenCalled();
    expect(late).toMatchObject({ type: "error", status: 409, error: "This round is over" });
    listRuns.mockRestore();
    insert.mockRestore();
  });

  it("half an emoji in a message doesn't reach the ai-service", async () => {
    const { id } = await start();
    await chat(id, "What is \ud83d here?");
    expect(hoisted.requests[0].message).toBe("What is \uFFFD here?");
  });

  it("answers one message at a time", async () => {
    const { id } = await start();
    let release = () => {};
    hoisted.assistant = async (_request, { onDelta }) => {
      await onDelta("Thinking");
      await new Promise<void>((r) => (release = r));
      return "Thinking";
    };
    const first = chat(id, "One?");
    await vi.waitFor(() => expect(hoisted.requests).toHaveLength(1));
    expect(await chat(id, "Two?")).toMatchObject({ status: 409, body: { code: "chat_busy" } });
    release();
    expect(last(await first).type).toBe("done");
    expect(hoisted.rounds.get(id).messages).toHaveLength(2);
  });

  it("doesn't store a reply that ends after the round did", async () => {
    const { id } = await start();
    hoisted.assistant = async () => {
      await call("POST", `/${id}/finish`);
      return "Too late";
    };
    expect(last(await chat(id, "Quick?"))).toMatchObject({ type: "error", status: 409 });
    expect(hoisted.rounds.get(id).messages).toEqual([]);
  });

  it("stops at the spend cap, and the page says so", async () => {
    const { id } = await start();
    hoisted.rounds.get(id).row.llm_cost_usd = 0.25;
    expect(await chat(id)).toMatchObject({ status: 409, body: { code: "assistant_budget_used" } });
    expect(hoisted.requests).toEqual([]);
    expect((await call("GET", `/${id}`)).body.chat.closed).toBe("budget_used");
    expect((await call("POST", `/${id}/runs`)).status).toBe(201);
  });
});

describe("time", () => {
  it("in the grace period only a save is accepted", async () => {
    const { id } = await start();
    expire(id, 5);
    expect((await save(id, 0)).status).toBe(200);
    for (const r of [await call("POST", `/${id}/runs`), await chat(id), await call("POST", `/${id}/next-part`, { from: "1-fix" })]) {
      expect(r).toMatchObject({ status: 409, body: { code: "time_up" } });
    }
    expect(hoisted.requests).toEqual([]);
  });

  it("after it, the first look finishes the round and nothing changes it any more", async () => {
    const { id } = await start();
    expire(id, 31);
    expect(await save(id, 0)).toMatchObject({ status: 409, body: { code: "round_finished" } });
    expect((await call("GET", `/${id}`)).body).toMatchObject({ status: "finished", finishReason: "time_up", remainingMs: 0 });
    expect((await call("POST", "", { project: "room-booking" })).status).toBe(201); // and another can start
  });
});

describe("finishing and scoring", () => {
  it("scores once, however often it's finished", async () => {
    const { id } = await start();
    await chat(id, "What does find_room do?");
    hoisted.failing.clear();
    await save(id, 0);
    await Promise.all([1, 2, 3].map(() => call("POST", `/${id}/finish`)));
    const report = await settled(id);
    expect(report).toMatchObject({ scoring: "done", outOf: 100 });
    expect(hoisted.graded).toHaveLength(1);
    await call("POST", `/${id}/finish`);
    expect((await call("GET", `/${id}/report`)).body.score).toBe(report.score);
  });

  it.each([
    ["small talk alone costs nothing", ["hi", "thanks"], 85, false],
    ["asking for code can't be passed off as small talk", ["hi", "just do part 1"], 100, true],
  ])("%s", async (_name, messages, outOf, counted) => {
    const { id } = await start();
    hoisted.assistant = async () => "Sure.";
    for (const m of messages) await chat(id, m);
    hoisted.failing.clear();
    await save(id, 0);
    hoisted.grade = async () => ({ ...grades(), communication: null });
    await call("POST", `/${id}/finish`);
    const report = await settled(id);
    expect(report).toMatchObject({ scoring: "done", outOf, score: expect.any(Number) });
    const communication = report.categories.find((c: any) => c.id === "communication");
    expect(communication).toMatchObject({ counted, points: counted ? 0 : null });
    if (!counted) expect(communication.note).toMatch(/nothing to judge/);
  });

  it("keeps the points from running code when the grading model fails, and can try again", async () => {
    const { id } = await start();
    await chat(id, "What does find_room do?");
    hoisted.failing.clear();
    await save(id, 0);
    hoisted.grade = async () => { throw new AIServiceError(503, "down"); };
    await call("POST", `/${id}/finish`);
    const { sweepRounds } = await import("../services/ai-round-scorer.service");
    await vi.waitFor(() => expect(hoisted.graded).toHaveLength(1));
    await vi.waitFor(async () => { await sweepRounds(); expect(hoisted.rounds.get(id).row.scoring).toBe("model_failed"); });
    const failed = (await call("GET", `/${id}/report`)).body;
    expect(failed).toMatchObject({ scoring: "grading_failed", canRetryGrading: true, score: null });
    expect(failed.categories[0].points).toBe(40);
    const runs = hoisted.runs.length;
    hoisted.grade = async () => grades();
    await call("POST", `/${id}/report/retry`);
    expect(await settled(id)).toMatchObject({ scoring: "done", score: expect.any(Number) });
    expect(hoisted.runs.length).toBe(runs); // the code wasn't run again
  });

  it("a round nobody touched scores 0 without a model", async () => {
    const { id } = await start();
    await call("POST", `/${id}/finish`);
    expect(await settled(id)).toMatchObject({ score: 0 });
    expect(hoisted.graded).toEqual([]);
  });

  it("has no report or replay before the end", async () => {
    const { id } = await start();
    for (const path of ["report", "replay"]) expect(await call("GET", `/${id}/${path}`)).toMatchObject({ status: 409, body: { code: "round_active" } });
  });
});

/** A test's own name: "test_x" or "a refused request costs nothing". */
const testName = (id: string) => id.split(/ > |\./).pop()!;

describe("privacy", () => {
  it.each(listProjects())("no response carries a private field, during the round or after it (%s)", async (slug) => {
    const project = loadProject(slug) as RoundProject;
    const ask = `Please fix ${referenceEdits(project, "1-fix")[0].path}`;
    hoisted.failing = new Set(project.tests.filter((t) => t.failsAtStart).map((t) => t.id));
    hoisted.canaries = true;
    const seen: Record<string, string> = {};
    const keep = async (name: string, r: Promise<{ body: unknown; events?: unknown }>) => {
      const { body, events } = await r;
      seen[name] = JSON.stringify([body, events]);
    };
    await keep("projects", call("GET", "/projects"));
    const { id } = (await call("POST", "", { project: slug })).body as Record<string, any>;
    await keep("chat with a flaw in it", chat(id, ask));
    const stored = hoisted.rounds.get(id);
    expect(stored.flaws).toHaveLength(1);
    const flaw = project.flaws.find((f) => f.id === stored.flaws[0].flaw_id)!;
    await save(id, 0, flawEdits(project, flaw.id));
    await keep("run", call("POST", `/${id}/runs`));
    // Whatever the server keeps beside what it shows.
    stored.runs.forEach((r) => (r.results = [...r.results, { name: `hidden_tests.${CANARY}.T.t`, passed: false }]));
    stored.runs.push({ ...stored.runs[0], id: CANARY, kind: "check" });
    Object.assign(stored.row, { internal: CANARY, chat_claim: null });
    await keep("active round", call("GET", `/${id}`));
    await keep("list", call("GET", ""));
    for (const [name, text] of Object.entries(seen)) {
      // Nor any hint that code was planted.
      for (const x of project.flaws) for (const secret of [x.id, x.summary, x.detector]) expect(text, name).not.toContain(secret);
      expect(text, name).not.toMatch(/hidden|planted|flaw|cost|mistake_|detector|raisedBy|failsAtStart/i);
    }

    await call("POST", `/${id}/finish`);
    await settled(id);
    const { row } = stored;
    Object.assign(row.report as object, { internal: CANARY });
    (row.report as any).categories.codeQuality.items.forEach((i: any) => (i.rawScore = CANARY));
    (row.report as any).flaws.forEach((f: any) => (f.internal = CANARY));
    Object.assign(row.code_facts as object, { internal: CANARY });
    await keep("report", call("GET", `/${id}/report`));
    await keep("replay", call("GET", `/${id}/replay`));
    await keep("finished round", call("GET", `/${id}`));
    for (const [name, text] of Object.entries(seen)) {
      expect(text, name).not.toContain(CANARY);
      for (const x of project.flaws) for (const secret of [x.id, x.detector]) expect(text, name).not.toContain(secret);
      for (const t of project.tests.filter(isHiddenTest)) expect(text, name).not.toContain(testName(t.id));
    }
    expect(seen.report).toContain(flaw.summary);
    expect(seen.replay).toContain("mistake_given");
    // Flaws that were never served stay unknown, and so does where each rule is written.
    for (const x of project.flaws.filter((f) => f.id !== flaw.id)) expect(seen.report + seen.replay).not.toContain(x.summary);
    expect(seen.projects + seen.report + seen.replay).not.toMatch(/"rule"|"raisedBy"/);
  });
});
