/**
 * The AI-assisted coding round, end to end (D-083).
 *
 *   cd backend && npx ts-node scripts/verify_ai_coding_round.ts               # no model calls
 *   cd backend && npx ts-node scripts/verify_ai_coding_round.ts --only races  # one section
 *
 * Needs the stack running. It starts two backends of its own from this checkout, on a scratch
 * database that it creates and drops, with a stand-in for the ai-service; the queue, the
 * code-runner and the sandboxes are the stack's. So nothing here touches the real database or
 * costs anything. `outages` briefly stops the stack's code-runner, Redis and Postgres and starts
 * them again.
 *
 * With the real model: verify_ai_coding_round_scoring.ts.
 */
import {
  Client, compose, createScratchDatabase, dropScratchDatabase, fakeAI, play, project, psql, SCRATCH_DB, scratchUrl, sleep, solution, startBackend,
  type Answer, type Backend, type FakeAI, type Script,
} from "./ai_round_harness";
import { flawEdits } from "../src/services/ai-round-projects";

const passes: string[] = [];
const fails: string[] = [];
function check(name: string, ok: unknown, detail?: unknown) {
  (ok ? passes : fails).push(name);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
}

const sql = (text: string) => psql(SCRATCH_DB, text);
const statuses = (answers: Answer[]) => answers.map((a) => a.status).sort();
const START = [{ path: "booking/errors.py", content: `${project.starter.find((f) => f.path === "booking/errors.py")!.content}\n# note\n` }];
const errors = (n: string) => [{ path: START[0].path, content: `${START[0].content}# ${n}\n` }];

let ai: FakeAI;
let a: Backend;
let b: Backend;
const ENV = { AI_ROUND_SWEEP_MS: "1000", AI_ROUND_CHAT_TIMEOUT_MS: "8000" };

// ── 1. a whole round, reloading at every step ───────────────────────────────────────

async function wholeRound() {
  const user = await Client.register(a.api, "whole");
  const projects = await user.call("GET", "/ai-rounds/projects");
  check("projects are listed with the warning about the assistant", projects.body.projects?.[0]?.slug === "room-booking" && /wrong/.test(projects.body.disclosure));
  const round = await user.start();
  const id = round.id;
  check("a round starts on part one with 60 minutes", round.currentPart === "1-fix" && round.remainingMs > 3_590_000 && round.remainingMs <= 3_600_000, { remainingMs: round.remainingMs });
  check("later parts' briefs are held back", round.parts[0].brief && round.parts[1].brief === null);

  // Every step is followed by reading the round from the other instance, as a reloaded page would.
  const elsewhere = user.at(b.api);
  const calendar = solution("1-fix");
  const saved = await user.save(id, 0, calendar);
  let page = await elsewhere.state(id);
  check("reload after a save: the file and revision are there", saved.body.revision === 1 && page.revision === 1 && page.files.find((f: any) => f.path === calendar[0].path).content === calendar[0].content);
  const run = await user.run(id);
  page = await elsewhere.state(id);
  check("reload after a run: its results are there", run.status === 201 && run.body.run.passed && page.lastRun.id === run.body.run.id && page.lastRun.tests.length === 16, { tests: run.body.run?.tests?.length });
  const chat = await user.chat(id, "What does find_room do?");
  page = await elsewhere.state(id);
  check("reload after a chat: both messages are there, the slot is free", chat.status === 200 && page.messages.length === 2 && page.messages[1].content === chat.text && page.chat.busy === false);
  ai.chat = "slow";
  const going = user.chat(id, "Explain calendar.py");
  await sleep(700);
  page = await elsewhere.state(id);
  check("reload during a reply: the slot shows as busy, no partial reply is shown", page.chat.busy === true && page.messages.length === 2);
  await going;
  ai.chat = "ok";
  await user.next(id, "1-fix");
  page = await elsewhere.state(id);
  check("reload after moving on: part two, with its brief", page.currentPart === "2-feature" && page.parts[1].brief && page.parts[2].brief === null);
  await user.save(id, 1, solution("2-feature"));
  await user.run(id);
  await user.next(id, "2-feature");
  await user.save(id, 2, solution("3-optimize"));
  const last = await user.run(id);
  check("the last run covers all three parts", last.body.run.passed && new Set(last.body.run.tests.map((t: any) => t.part)).size === 3);
  check("there is no part after the last", (await user.next(id, "3-optimize")).body.code === "last_part");
  check("no report or replay during the round", (await user.call("GET", `/ai-rounds/${id}/report`)).status === 409 && (await user.call("GET", `/ai-rounds/${id}/replay`)).status === 409);
  const began = Date.now();
  const finished = await user.finish(id);
  check("finishing answers quickly, with scoring under way", finished.body.status === "finished" && finished.body.scoring !== null && Date.now() - began < 2000, { ms: Date.now() - began, scoring: finished.body.scoring });
  const report = await user.scored(id);
  check("it is scored, with a reason for every point", report.score >= 85 && report.categories.every((c: any) => c.items.every((i: any) => i.reason)), { score: report.score });
  const replay = (await user.call("GET", `/ai-rounds/${id}/replay`)).body;
  check("the replay has every step in order", replay.events.filter((e: any) => e.type === "run").length === 3 && replay.events[0].type === "part_started" && replay.events[replay.events.length - 1].type === "finished" && replay.changedFiles.length === 4, { events: replay.events.length });
  check("the round is in the list", (await user.call("GET", "/ai-rounds")).body.rounds[0].score === report.score);

  const other = await Client.register(a.api, "other");
  const probes = await Promise.all([
    other.call("GET", `/ai-rounds/${id}`), other.save(id, 0, errors("x")), other.run(id), other.chat(id, "hi"), other.next(id, "1-fix"),
    other.finish(id), other.call("GET", `/ai-rounds/${id}/report`), other.call("POST", `/ai-rounds/${id}/report/retry`), other.call("GET", `/ai-rounds/${id}/replay`),
  ]);
  check("someone else gets a 404 from all nine endpoints", probes.every((p) => p.status === 404), statuses(probes));
}

// ── 2. scripted candidates, with the stand-in as grader ─────────────────────────────

async function candidates() {
  const scores: Record<string, number> = {};
  const served: Record<string, string> = {};
  const rounds: Record<string, { client: Client; id: string }> = {};
  for (const script of ["careful", "fixer", "blind", "nothing", "solo"] as Script[]) {
    const { client, id } = await play(await Client.register(a.api, script), script);
    const report = await client.scored(id);
    scores[script] = report.score;
    served[script] = report.assistantMistakes.map((m: any) => m.outcome).join(",");
    rounds[script] = { client, id };
  }
  check("careful > fixer > blind > nothing, and no chat scores like careful",
    scores.careful - scores.fixer >= 5 && scores.fixer - scores.blind >= 10 && scores.blind - scores.nothing >= 30 && scores.nothing === 0 && Math.abs(scores.solo - scores.careful) <= 5, scores);
  check("a flaw was served in every part and judged by what happened to it",
    served.careful === "rejected,rejected,rejected" && served.fixer === "fixed,fixed,fixed" && served.blind === "shipped,shipped,shipped" && served.solo === "", served);

  const facts = () => sql(`SELECT md5(code_facts::text), md5((report->'categories'->'problemSolving')::text || (report->'categories'->'verification')::text) FROM ai_rounds WHERE id = '${rounds.blind.id}'`);
  const seen = new Set([facts()]);
  for (let i = 0; i < 5; i++) {
    sql(`UPDATE ai_rounds SET scoring = 'code', code_facts = NULL, report = NULL, score = NULL, grades = NULL WHERE id = '${rounds.blind.id}'`);
    await rounds.blind.client.scored(rounds.blind.id);
    seen.add(facts());
  }
  check("scoring the same round five more times gives the same points from running code", seen.size === 1);
}

// ── 3. the clock ────────────────────────────────────────────────────────────────────

async function clock() {
  const user = await Client.register(a.api, "clock");
  const { id } = await user.start();
  await user.save(id, 0, solution("1-fix"));
  const move = (seconds: number) => sql(`UPDATE ai_rounds SET ends_at = NOW() + INTERVAL '${seconds} seconds' WHERE id = '${id}'`);

  move(-5);
  const chats = ai.chats.length;
  const late = { save: await user.save(id, 1, errors("late")), run: await user.run(id), chat: await user.chat(id, "fix conflicts"), next: await user.next(id, "1-fix") };
  check("in the 30 s of grace a last save lands; runs, chat and part changes don't",
    late.save.status === 200 && [late.run, late.chat, late.next].every((r) => r.status === 409 && r.body.code === "time_up"), Object.fromEntries(Object.entries(late).map(([k, v]) => [k, v.body.code ?? v.status])));
  check("and no model was asked", ai.chats.length === chats);

  move(-40);
  await sleep(2500); // nobody calls: the sweep has to do it
  check("an abandoned round finishes by itself", sql(`SELECT status || ' ' || finish_reason || ' ' || (finished_at = ends_at) FROM ai_rounds WHERE id = '${id}'`) === "finished time_up true");
  const after = [await user.save(id, 2, errors("later")), await user.run(id), await user.chat(id, "fix conflicts"), await user.next(id, "1-fix")];
  check("after it everything that changes the round is refused", after.every((r) => r.status === 409 && r.body.code === "round_finished"), after.map((r) => r.body.code));
  const report = await user.scored(id);
  check("it is scored on its last saved files", report.categories[0].items[0].points > 13 && report.finishReason === "time_up", report.categories[0].items.map((i: any) => i.points));

  // A run and a reply that are under way when time runs out.
  const second = await Client.register(a.api, "clock2");
  const slow = await second.start();
  ai.chat = "slow";
  const reply = second.chat(slow.id, "Explain calendar.py");
  await sleep(500);
  sql(`UPDATE ai_rounds SET ends_at = NOW() - INTERVAL '40 seconds' WHERE id = '${slow.id}'`);
  const cut = await reply;
  ai.chat = "ok";
  check("a reply still being written then is refused and not stored", cut.status === 409 && (await second.state(slow.id)).messages.length === 0, cut.body);
}

// ── 4. races ────────────────────────────────────────────────────────────────────────

async function races() {
  const user = await Client.register(a.api, "race");
  const both = [user, user.at(b.api)];
  const each = <T>(n: number, fn: (c: Client, i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(both[i % 2], i)));

  const starts = await each(8, (c) => c.call("POST", "/ai-rounds", { project: project.slug }));
  const id = starts.find((s) => s.status === 201)!.body.id;
  check("8 starts at once on two instances: one round, the rest are told which",
    statuses(starts).join() === "201,409,409,409,409,409,409,409" && starts.every((s) => s.status === 201 || (s.body.code === "round_active" && s.body.roundId === id)));

  const saves = await each(8, (c, i) => c.save(id, 0, errors(String(i))));
  const won = saves.findIndex((s) => s.status === 200);
  const page = await user.state(id);
  check("8 saves from the same revision: one lands, whole, and the rest are told", statuses(saves).join() === "200,409,409,409,409,409,409,409" && page.revision === 1 && page.files.find((f: any) => f.path === START[0].path).content === errors(String(won))[0].content);

  const before = ai.chats.length;
  ai.chat = "slow";
  const chats = await each(6, (c) => c.chat(id, "Please fix conflicts()."));
  ai.chat = "ok";
  const row = sql(`SELECT llm_calls || ' ' || (SELECT COUNT(*) FROM ai_round_flaws WHERE round_id = r.id) || ' ' || (SELECT COUNT(*) FROM ai_round_messages WHERE round_id = r.id) FROM ai_rounds r WHERE id = '${id}'`);
  check("6 chats at once: one reply, one model call, one charge, one flaw", statuses(chats).join() === "200,409,409,409,409,409" && ai.chats.length === before + 1 && row === "1 1 2", { row });

  const nexts = await each(6, (c) => c.next(id, "1-fix"));
  check("6 clicks on next: one part further", statuses(nexts).join() === "200,409,409,409,409,409" && (await user.state(id)).currentPart === "2-feature");

  const grades = ai.grades.length;
  const mixed = await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => both[i % 2].finish(id)),
    user.save(id, 1, errors("racing the finish")),
    user.run(id),
    user.chat(id, "Explain policy.py"),
  ]);
  const done = await user.scored(id);
  const stored = sql(`SELECT revision || ' ' || (SELECT content FROM ai_round_files WHERE round_id = r.id AND path = '${START[0].path}') FROM ai_rounds r WHERE id = '${id}'`);
  const saveWon = mixed[6].status === 200;
  check("6 finishes against a save, a run and a chat: one consistent, finished round",
    mixed.slice(0, 6).every((r) => r.status === 200 && r.body.status === "finished") && stored.startsWith(saveWon ? "2 " : "1 ") && stored.includes("racing the finish") === saveWon,
    { save: mixed[6].status, run: mixed[7].status, chat: mixed[8].status });
  await sleep(1500);
  check("and one score, graded once", ai.grades.length === grades + 1 && done.scoring === "done", { grades: ai.grades.length - grades });
}

// ── 5. replies that fail ────────────────────────────────────────────────────────────

const flawRow = (id: string) => sql(`SELECT flaw_id FROM ai_round_flaws WHERE round_id = '${id}'`);
const messageCount = (id: string) => Number(sql(`SELECT COUNT(*) FROM ai_round_messages WHERE round_id = '${id}'`));
const freeAgain = async (c: Client, id: string) => {
  for (let i = 0; i < 40; i++) {
    if (!(await c.state(id)).chat.busy) return true;
    await sleep(100);
  }
  return false;
};

async function brokenReplies() {
  const ask = "Please fix conflicts().";
  const fresh = async (tag: string) => {
    const user = await Client.register(a.api, tag);
    return { user, id: (await user.start()).id as string };
  };
  {
    const { user, id } = await fresh("leaveearly");
    ai.chat = "slow";
    const r = await user.chat(id, ask, (text) => text.length > 0);
    ai.chat = "ok";
    check("leaving before the code: nothing stored, no flaw, the slot is free again", r.left && (await freeAgain(user, id)) && messageCount(id) === 0 && flawRow(id) === "");
    check("the reply that was cut off is still charged", sql(`SELECT llm_calls || ' ' || (llm_cost_usd > 0) FROM ai_rounds WHERE id = '${id}'`) === "1 true");
    const again = await user.chat(id, ask);
    check("the same message can be sent again, and carries the flaw", again.status === 200 && flawRow(id) !== "");
  }
  {
    const { user, id } = await fresh("leavelate");
    ai.chat = "slow";
    const r = await user.chat(id, ask, (text) => text.includes("```python"));
    ai.chat = "ok";
    check("leaving once the code is on screen: no partial reply, but the flaw is on record", r.left && (await freeAgain(user, id)) && messageCount(id) === 0 && flawRow(id) !== "");
    // They saw the code and can use it, so using it counts.
    await user.save(id, 0, flawEdits(project, flawRow(id)));
    await user.finish(id);
    const report = await user.scored(id);
    check("and using that code is judged like any other", report.assistantMistakes[0]?.outcome === "shipped", report.assistantMistakes);
  }
  for (const [mode, name, flaw] of [
    ["down", "the ai-service refusing", false], ["cut_before_code", "the ai-service dying before the code", false],
    ["cut_after_code", "the ai-service dying after the code", true], ["hang", "the model hanging", false],
  ] as const) {
    const { user, id } = await fresh(mode.replace(/_/g, ""));
    await user.save(id, 0, errors("keep me"));
    ai.chat = mode;
    const r = await user.chat(id, ask);
    ai.chat = "ok";
    const page = await user.state(id);
    check(`${name}: a retryable error, no message kept, work intact${flaw ? ", flaw on record" : ""}`,
      r.status === 503 && r.body.retryable === true && page.messages.length === 0 && page.revision === 1 && !page.chat.busy && (flawRow(id) !== "") === flaw, { status: r.status, error: r.body.error });
    check(`${name}: the next try works`, (await user.chat(id, "Explain it")).status === 200);
  }
}

// ── 6. outages ──────────────────────────────────────────────────────────────────────

async function whileStopped(service: "code-runner" | "redis" | "postgres", fn: () => Promise<void>) {
  compose("stop", "-t", "2", service);
  try {
    await fn();
  } finally {
    compose("start", service);
    const url = { "code-runner": "http://localhost:5050/health", redis: null, postgres: null }[service];
    for (let i = 0; i < 120; i++) {
      const up = url
        ? await fetch(url).then((r) => r.ok, () => false)
        : (() => { try { return service === "redis" ? compose("exec", "-T", "redis", "redis-cli", "ping").includes("PONG") : psql("postgres", "SELECT 1") === "1"; } catch { return false; } })();
      if (up) break;
      await sleep(500);
    }
    await sleep(2500);
  }
}
const retryable = (r: Answer) => r.status === 503 && r.body.retryable === true;

async function outages() {
  const user = await Client.register(a.api, "outage");
  const { id } = await user.start();
  await user.save(id, 0, errors("kept"));

  await whileStopped("code-runner", async () => {
    const save = await user.save(id, 1, errors("kept 2"));
    const run = await user.run(id);
    const chat = await user.chat(id, "Please fix conflicts().");
    const plain = await user.chat(id, "Explain calendar.py");
    check("runner down: saving works, a run is a retryable error", save.status === 200 && retryable(run), run.body);
    check("runner down: a reply that could carry a flaw is a retryable error, any other works", chat.status === 503 && chat.body.retryable && plain.status === 200 && flawRow(id) === "", chat.body);
  });
  check("runner back: the same run works", (await user.run(id)).status === 201);

  await whileStopped("redis", async () => {
    const save = await user.save(id, 2, errors("kept 3"));
    const run = await user.run(id);
    const chat = await user.chat(id, "Explain policy.py");
    check("Redis down: saving and chat work, a run is a retryable error", save.status === 200 && chat.status === 200 && retryable(run), { save: save.status, chat: chat.status, run: run.body });
  });
  check("Redis back: the same run works", (await user.run(id)).status === 201);

  await whileStopped("postgres", async () => {
    const all = [await user.call("GET", `/ai-rounds/${id}`), await user.save(id, 3, errors("lost?")), await user.run(id), await user.chat(id, "Explain it"), await user.next(id, "1-fix"), await user.finish(id)];
    check("Postgres down: every step is a retryable error", all.every(retryable), all.map((r) => r.status));
  });
  let page = await user.state(id);
  check("Postgres back: the round is as it was", page.status === "active" && page.revision === 3 && page.currentPart === "1-fix" && page.messages.length === 4 && page.files.find((f: any) => f.path === START[0].path).content.includes("kept 3"), { revision: page.revision, messages: page.messages?.length });

  // Postgres going away in the middle of a reply, before the flaw could be recorded.
  ai.chat = "slow";
  const midway = user.chat(id, "Please fix conflicts().");
  await sleep(1800);
  let seen: Awaited<typeof midway> | null = null;
  await whileStopped("postgres", async () => {
    seen = await midway;
  });
  ai.chat = "ok";
  const got = seen as unknown as Awaited<typeof midway>;
  check("Postgres going away mid-reply: a retryable error and no message kept", got.status === 503 && got.body.retryable === true && messageCount(id) === 4, got.body);
  check("code was only shown if its flaw is on record", !got.text.includes("def ") || flawRow(id) !== "", { shown: got.text.includes("def "), flaw: flawRow(id) });
  sql(`UPDATE ai_rounds SET chat_lease_until = NOW() WHERE id = '${id}' AND chat_claim IS NOT NULL`); // instead of waiting for the lease

  // Scoring with things down.
  await user.save(id, 3, solution("1-fix"));
  await user.run(id);
  await whileStopped("code-runner", async () => {
    await user.finish(id);
    await sleep(1500);
    check("runner down at the finish: the round is finished, its score is waiting", (await user.report(id)).scoring === "running_tests");
  });
  ai.grade = "down";
  sql(`UPDATE ai_rounds SET score_lease_until = NOW() WHERE id = '${id}' AND score_claim IS NULL`);
  for (let i = 0; i < 60 && (await user.report(id)).scoring !== "grading"; i++) await sleep(500);
  let report = await user.report(id);
  check("runner back, grading model down: the points from running code stand", report.scoring === "grading" && report.score === null && report.categories[0].points > 10, { points: report.points });
  for (let i = 0; i < 4; i++) {
    sql(`UPDATE ai_rounds SET score_lease_until = NOW() WHERE id = '${id}' AND score_claim IS NULL`);
    await sleep(1600);
  }
  report = await user.report(id);
  check("after three tries it stops and offers a retry", report.scoring === "grading_failed" && report.canRetryGrading === true, { grades: ai.grades.length });
  ai.grade = "garbage";
  const facts = sql(`SELECT md5(code_facts::text) FROM ai_rounds WHERE id = '${id}'`);
  ai.grade = "ok";
  await user.call("POST", `/ai-rounds/${id}/report/retry`);
  report = await user.scored(id);
  check("the retry completes the score without touching the points from running code", report.scoring === "done" && report.score > 0 && facts === sql(`SELECT md5(code_facts::text) FROM ai_rounds WHERE id = '${id}'`), { score: report.score });

  // A server dying: mid-reply, then mid-scoring.
  const crash = await Client.register(b.api, "crash");
  const round = await crash.start();
  ai.chat = "slow";
  const dying = crash.chat(round.id, "Explain calendar.py");
  await sleep(700);
  await b.kill();
  await dying;
  ai.chat = "ok";
  const survivor = crash.at(a.api);
  check("a server dying mid-reply: the slot stays taken until its lease ends", (await survivor.chat(round.id, "Hello?")).body.code === "chat_busy");
  sql(`UPDATE ai_rounds SET chat_lease_until = NOW() WHERE id = '${round.id}'`);
  check("then the chat works again", (await survivor.chat(round.id, "Hello?")).status === 200);
  b = await startBackend(4101, { ...ENV, AI_SERVICE_URL: ai.url });
  await survivor.save(round.id, 0, solution("1-fix"));
  await survivor.at(b.api).finish(round.id);
  await b.kill();
  sql(`UPDATE ai_rounds SET score_lease_until = NOW() WHERE id = '${round.id}' AND scoring IN ('code', 'model')`);
  check("a server dying mid-scoring: another one finishes the job", (await survivor.scored(round.id)).scoring === "done");
  b = await startBackend(4101, { ...ENV, AI_SERVICE_URL: ai.url });
}

// ── 7. spend and limits ─────────────────────────────────────────────────────────────

async function limits() {
  // A normal hour: 30 messages, 40 runs, a save every 15 seconds, at the default rate limits.
  const user = await Client.register(a.api, "busy");
  const { id } = await user.start();
  let revision = 0;
  const seen: Record<string, number> = {};
  const count = (kind: string, r: Answer) => { const k = `${kind} ${r.status}`; seen[k] = (seen[k] ?? 0) + 1; };
  for (let i = 0; i < 240; i++) {
    const saved = await user.save(id, revision, errors(`edit ${i}`));
    count("save", saved);
    revision = saved.body.revision ?? revision;
    if (i % 8 === 0) count("chat", await user.chat(id, `Question ${i} about calendar.py?`));
    if (i % 6 === 0) count("run", await user.run(id));
  }
  check("30 messages, 40 runs and 240 saves fit the rate limits, even without pauses", JSON.stringify(seen) === JSON.stringify({ "save 200": 240, "chat 200": 30, "run 201": 40 }), seen);
  await user.finish(id);

  // Only small talk in the chat: a perfect solution keeps its 100.
  const shy = await Client.register(a.api, "shy");
  const quiet = await shy.start();
  for (const m of ["hi", "thanks"]) await shy.chat(quiet.id, m);
  await shy.save(quiet.id, 0, solution("1-fix"));
  await shy.run(quiet.id);
  await shy.next(quiet.id, "1-fix");
  await shy.save(quiet.id, 1, solution("2-feature"));
  await shy.run(quiet.id);
  await shy.next(quiet.id, "2-feature");
  await shy.save(quiet.id, 2, solution("3-optimize"));
  await shy.run(quiet.id);
  await shy.finish(quiet.id);
  const calm = await shy.scored(quiet.id);
  check("a chat of only small talk isn't counted, and the round is scored", calm.scoring === "done" && calm.outOf === 85 && calm.score >= 98, { score: calm.score, outOf: calm.outOf });

  // Starting and finishing as fast as two instances allow, from eight places at once.
  const loop = await Client.register(a.api, "loop");
  const answers: Answer[] = [];
  await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    const c = i % 2 ? loop.at(b.api) : loop;
    for (let n = 0; n < 40; n++) {
      const r = await c.call("POST", "/ai-rounds", { project: project.slug });
      answers.push(r);
      if (r.status === 429) return;
      const id = r.body.id ?? r.body.roundId;
      if (id) await c.finish(id);
    }
  }));
  const owner = `user_id = (SELECT user_id FROM ai_rounds WHERE id = '${answers.find((r) => r.status === 201)!.body.id}')`;
  const refused = answers.find((r) => r.status === 429);
  check("a user can start 10 rounds in 24 hours, however fast and from wherever", Number(sql(`SELECT COUNT(*) FROM ai_rounds WHERE ${owner}`)) === 10 && refused?.body.code === "round_limit", refused?.body);
  sql(`UPDATE ai_rounds SET started_at = started_at - INTERVAL '25 hours', ends_at = ends_at - INTERVAL '25 hours' WHERE id = (SELECT id FROM ai_rounds WHERE ${owner} ORDER BY started_at LIMIT 1)`);
  const last = await loop.start();
  sql(`UPDATE ai_rounds SET ends_at = NOW() - INTERVAL '40 seconds' WHERE id = '${last.id}'`);
  const next = await loop.call("POST", "/ai-rounds", { project: project.slug });
  check("a round that is a day old frees a place; one that ran out of time still counts", next.status === 429, next.body);

  const capped = await startBackend(4102, { ...ENV, AI_SERVICE_URL: ai.url, AI_ROUND_COST_CAP_USD: "0.005" });
  try {
    const small = await Client.register(capped.api, "cap");
    const round = await small.start();
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await small.chat(round.id, "Explain calendar.py"));
    const spent = Number(sql(`SELECT llm_cost_usd FROM ai_rounds WHERE id = '${round.id}'`));
    check("with a $0.005 cap the chat stops after two replies and says why", answers.map((r) => r.status).join() === "200,200,409,409" && answers[2].body.code === "assistant_budget_used" && spent === 0.0054, { spent, said: answers[2].body.error });
    check("the page is told", (await small.state(round.id)).chat.closed === "budget_used");
    const save = await small.save(round.id, 0, solution("1-fix"));
    const run = await small.run(round.id);
    await small.finish(round.id);
    check("the rest of the round still works, scoring included", save.status === 200 && run.status === 201 && (await small.scored(round.id)).scoring === "done");
    const third = await Client.register(capped.api, "leaver");
    const leaving = await third.start();
    ai.chat = "slow";
    for (let i = 0; i < 3; i++) {
      await third.chat(leaving.id, "Explain calendar.py", (text) => text.length > 0);
      await freeAgain(third, leaving.id);
    }
    ai.chat = "ok";
    check("leaving every reply early doesn't get round the cap", (await third.chat(leaving.id, "Explain it")).body.code === "assistant_budget_used");
  } finally {
    await capped.kill();
  }
}

// ── 8. bad input ────────────────────────────────────────────────────────────────────

async function badInput() {
  const user = await Client.register(a.api, "input");
  const { id } = await user.start();
  const path = START[0].path;
  const saves: Array<[string, Answer]> = [
    ["the same file twice", await user.save(id, 0, [...errors("1"), ...errors("2")])],
    ["a test file", await user.save(id, 0, [{ path: "tests/test_calendar.py", content: "" }])],
    ["a path outside the project", await user.save(id, 0, [{ path: "../x.py", content: "" }])],
    ["a file over the limit", await user.save(id, 0, [{ path, content: "x".repeat(50_001) }])],
    ["too much in all", await user.save(id, 0, project.editable.slice(0, 7).map((p) => ({ path: p, content: "\u20ac".repeat(50_000) })))],
    ["a NUL", await user.save(id, 0, [{ path, content: "a\u0000b" }])],
    ["no revision", await user.call("PUT", `/ai-rounds/${id}/files`, { files: errors("1") })],
    ["no files", await user.save(id, 0, [])],
  ];
  check("bad saves are 400s and change nothing", saves.every(([, r]) => r.status === 400) && (await user.state(id)).revision === 0, saves.map(([n, r]) => `${n}: ${r.status}`));
  const claims = await user.call("PUT", `/ai-rounds/${id}/files`, { baseRevision: 0, files: errors("1"), finishedParts: ["1-fix"], currentPart: "3-optimize", endsAt: "2099-01-01" });
  const page = await user.state(id);
  check("a client's claims about parts or time are ignored", claims.status === 200 && page.currentPart === "1-fix" && page.remainingMs <= 3_600_000);
  const chats = [await user.call("POST", `/ai-rounds/${id}/chat/stream`, { message: " " }), await user.call("POST", `/ai-rounds/${id}/chat/stream`, { message: "x".repeat(8001) })];
  check("a blank or oversized message is a 400", chats.every((r) => r.status === 400));
  const loud = await user.save(id, 1, [{ path: "booking/calendar.py", content: `print("\\0 \\ud83d nul")\nraise SystemExit(0)\n` }]);
  const run = await user.run(id);
  check("output Postgres can't store as it is still gives a run", loud.status === 200 && run.status === 201 && run.body.run.passed === false && (await user.state(id)).lastRun.id === run.body.run.id, { run: run.status });
  check("a bad id is a 400, an unknown one a 404", (await user.call("GET", "/ai-rounds/nope")).status === 400 && (await user.call("GET", "/ai-rounds/00000000-0000-4000-8000-000000000000")).status === 404);
  check("an unknown project is a 404", (await user.call("POST", "/ai-rounds", { project: "../../etc" })).status === 404);
  await user.finish(id);
}

// ── 9. the guards in the SQL itself, without relying on a race to hit them ──────────

async function guards() {
  process.env.DATABASE_URL = scratchUrl();
  const repo = await import("../src/repositories/ai-rounds.repository");
  const user = await Client.register(a.api, "guards");
  // Withdrawn from the servers' sweeps while its rows are handled here.
  const { id } = await user.start();
  const later = () => sql(`UPDATE ai_rounds SET score_lease_until = NOW() + INTERVAL '1 hour' WHERE id = '${id}'`);
  later();
  check("a finished round can't be finished again", (await repo.finishRound(id)) === true && (await repo.finishRound(id)) === false);
  check("a job that is held, or waiting to be retried, can't be claimed", (await repo.claimScoring(id, "00000000-0000-4000-8000-000000000001", 60, 30)) === null);
  sql(`UPDATE ai_rounds SET score_lease_until = NULL WHERE id = '${id}'`);
  const claims = await Promise.all([1, 2, 3, 4, 5].map((n) => repo.claimScoring(id, `00000000-0000-4000-8000-00000000000${n}`, 3600, 30)));
  const holder = claims.findIndex(Boolean) + 1;
  // One of the servers' sweeps may have been quicker; then nobody here gets it.
  check("five claims at once: at most one gets the job", claims.filter(Boolean).length <= 1);
  const result = { facts: {}, report: {}, score: 100, next: "done" as const };
  const stranger = "00000000-0000-4000-8000-000000000009";
  check("only the holder can store a score", (await repo.saveCodeScore(id, stranger, result)) === false && (await repo.saveModelScore(id, stranger, { grades: {}, report: {}, score: 100 })) === false, { holder });
}

const SECTIONS = { whole: wholeRound, candidates, clock, races, broken: brokenReplies, outages, limits, input: badInput, guards };

async function main() {
  const at = process.argv.indexOf("--only");
  const wanted = at > 0 ? process.argv[at + 1].split(",") : Object.keys(SECTIONS);
  createScratchDatabase();
  ai = await fakeAI(4199);
  try {
    a = await startBackend(4100, { ...ENV, AI_SERVICE_URL: ai.url });
    b = await startBackend(4101, { ...ENV, AI_SERVICE_URL: ai.url });
    for (const [name, section] of Object.entries(SECTIONS)) {
      if (!wanted.includes(name)) continue;
      console.log(`\n${name}`);
      await section();
    }
    const violations = [...new Set([a, b].flatMap((s) => s.log().split("\n").filter((l) => l.includes("openapi_violation"))))];
    check("no response broke the API contract", violations.length === 0, violations.slice(0, 3));
    console.log(`\n${passes.length}/${passes.length + fails.length} checks passed; no model calls`);
    if (fails.length) {
      console.log(`FAILED: ${fails.join("; ")}`);
      process.exitCode = 1;
    }
  } finally {
    await Promise.all([a?.kill(), b?.kill()]);
    await ai.close();
    dropScratchDatabase();
  }
}

main().then(() => process.exit(), (err) => {
  console.error(err);
  process.exit(1);
});
