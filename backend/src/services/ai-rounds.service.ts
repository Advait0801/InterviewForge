import { randomUUID } from "node:crypto";
import { withTransaction, type Queryable } from "../db";
import * as repo from "../repositories/ai-rounds.repository";
import type { RoundRow } from "../repositories/ai-rounds.repository";
import { buildProjectRun, checkEdits, isHiddenTest, loadProject, overlay, type RoundProject } from "./ai-round-projects";
import { runTests, storable } from "./ai-round-runs";
import { hasFlawLines, hashFiles, realEdits, sameFiles } from "./ai-round-scoring";
import { charge, GRACE_SECONDS, MAX_MODEL_ATTEMPTS, scoreRound } from "./ai-round-scorer.service";
import {
  messageView,
  projectList,
  replayView,
  reportView,
  ROUND_MINUTES,
  roundList,
  roundView,
  runView,
  type ChatClosed,
} from "./ai-round-views";
import type { ProjectFile, ProjectRunResult } from "./code-runner.client";
import { askAssistant, buildAssistantRequest, type AssistantTurn } from "./coding-assistant.service";
import { DomainError, badRequest, notFound } from "./errors";
import { recordUsage, usageSoFar, withUsage } from "./llm-usage";

/**
 * The AI-assisted coding round (D-083): a 60-minute session on one multi-file project, in parts,
 * with the chat assistant beside it. The server owns everything that decides the score: the clock,
 * the current part, the files, the chat, which planted flaws were served and which parts work.
 * A client sends file edits, a message or an action, and names the state it acted on.
 *
 * Everything that changes a round takes its row lock first, so saves, chat turns, part changes and
 * finishing never interleave. Code and models run outside transactions, and what they produced is
 * stored only if the round is still open.
 */

export const MAX_RUNS = 200;
/** Replies asked for, failed and abandoned ones included. A normal round needs about 30. */
export const MAX_CHAT_ATTEMPTS = 120;
/**
 * Rounds a user can start in a rolling 24 hours, whether they finish them or let them run out. Each
 * one can cost grading calls and at least six sandbox runs. Counted in the database, so it holds on
 * every instance and through a Redis outage.
 */
const LIMIT_HOURS = 24;
function roundLimit(): number {
  const set = Number.parseInt(process.env.AI_ROUND_DAILY_LIMIT ?? "", 10);
  return Number.isFinite(set) && set > 0 ? set : 10;
}
/** One reply, with the test run that may come before it. Past this it's given up on, and can be retried. */
const chatTimeoutMs = () => Number(process.env.AI_ROUND_CHAT_TIMEOUT_MS) || 120_000;
/** Renewed while a reply is being written, so it lapses soon after the server writing it dies, and only then. */
const CHAT_LEASE_SECONDS = 30;
const CHAT_RENEW_MS = 10_000;
/** Spend per round after which the chat stops answering. */
const costCapUsd = () => Number(process.env.AI_ROUND_COST_CAP_USD ?? 0.25);
/**
 * What a reply that was cut off is charged. The ai-service can't report its cost once the caller
 * has gone (D-067), and it must not be free, or leaving early would get round the cap. A whole
 * reply averages $0.0027 (D-082).
 */
export const ABORTED_REPLY_USD = 0.003;

const roundNotFound = () => notFound("Round not found");
const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) => new DomainError(409, message, { code, ...extra });
const roundOver = () => conflict("round_finished", "This round is over");
const timeUp = () => conflict("time_up", "Time is up for this round");

function projectOf(round: Pick<RoundRow, "project_slug">): RoundProject {
  const project = loadProject(round.project_slug);
  if (!project) throw new DomainError(409, "This round's project is no longer available", { code: "project_unavailable" });
  return project;
}

/** The caller's round. One whose time ran out is finished here, without waiting for the sweep. */
async function ownRound(id: string, userId: string): Promise<RoundRow> {
  const round = await repo.findOwnRound(id, userId, GRACE_SECONDS);
  if (!round) throw roundNotFound();
  if (round.status !== "active" || !round.past_grace) return round;
  await finishAndScore(id);
  return (await repo.findOwnRound(id, userId, GRACE_SECONDS))!;
}

async function finishAndScore(id: string): Promise<void> {
  if (await repo.finishRound(id)) void scoreRound(id);
}

/** Lock a round for a change. `late` allows the grace period: for work that was started in time. */
async function lockOpen(tx: Queryable, id: string, userId: string, { late }: { late: boolean }): Promise<RoundRow> {
  const round = await repo.lockRound(tx, id, GRACE_SECONDS);
  if (!round || round.user_id !== userId) throw roundNotFound();
  if (round.status !== "active") throw roundOver();
  if (late ? round.past_grace : round.past_end) throw timeUp();
  return round;
}

// ── starting and reading ────────────────────────────────────────────────────────────

export const listProjectsForUser = projectList;

export async function listRounds(userId: string) {
  await finishOverdueOf(userId);
  return roundList(await repo.listRounds(userId, GRACE_SECONDS));
}

async function finishOverdueOf(userId: string): Promise<void> {
  for (const id of await repo.finishOverdue(GRACE_SECONDS, userId)) void scoreRound(id);
}

const alreadyActive = (roundId: string | null) =>
  conflict("round_active", "You already have a round in progress. Finish it before starting another.", { roundId });

function inWords(seconds: number): string {
  const [n, unit] = seconds > 5400 ? [Math.ceil(seconds / 3600), "hour"] : [Math.ceil(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export async function startRound(userId: string, slug: string) {
  const project = loadProject(slug);
  if (!project) throw notFound("Project not found");
  await finishOverdueOf(userId);
  const id = randomUUID();
  const part = project.parts[0].id;
  await withTransaction(async (tx) => {
    await repo.lockUser(tx, userId);
    const active = await repo.findActiveId(userId, tx);
    if (active) throw alreadyActive(active);
    const limit = roundLimit();
    const wait = await repo.startsAgainIn(tx, userId, limit, LIMIT_HOURS);
    if (wait !== null) {
      throw new DomainError(
        429,
        `You can start ${limit} rounds in ${LIMIT_HOURS} hours. You can start the next one in ${inWords(wait)}.`,
        { code: "round_limit", retryAfterSeconds: wait }
      );
    }
    if (!(await repo.insertRound(tx, { id, userId, slug, part, minutes: ROUND_MINUTES }))) throw alreadyActive(null);
    await repo.insertPart(tx, id, part);
  });
  return getRound(id, userId);
}

function chatClosed(round: RoundRow): ChatClosed {
  if (round.llm_cost_usd >= costCapUsd()) return "budget_used";
  return round.chat_attempts >= MAX_CHAT_ATTEMPTS ? "message_limit" : null;
}

/** Everything a page needs to carry on after a reload. */
export async function getRound(id: string, userId: string) {
  const round = await ownRound(id, userId);
  projectOf(round);
  const [files, parts, messages, runs] = await Promise.all([
    repo.listFiles(id),
    repo.listParts(id),
    repo.listMessages(id),
    repo.listRuns(id),
  ]);
  return roundView({ round, files, parts, messages, runs, chatClosed: chatClosed(round) });
}

// ── saving ──────────────────────────────────────────────────────────────────────────

/**
 * Save changed files. `baseRevision` is the revision the client's copy came from: if another tab
 * has saved since, nothing is written and the client is told, instead of losing that work.
 */
export async function saveFiles(id: string, userId: string, baseRevision: number, files: ProjectFile[]) {
  await ownRound(id, userId);
  return withTransaction(async (tx) => {
    const round = await lockOpen(tx, id, userId, { late: true });
    if (baseRevision !== round.revision) {
      throw conflict("stale_revision", "These files were changed somewhere else. Reload them before saving.", { revision: round.revision });
    }
    const project = projectOf(round);
    checkEdits(project, files);
    if (files.some((f) => f.content.includes("\u0000"))) throw badRequest("A file can't contain a NUL character");

    const before = overlay(project.starter, await repo.listFiles(id, tx));
    const changed = files.filter((f) => before.find((b) => b.path === f.path)?.content !== f.content);
    if (changed.length === 0) return { revision: round.revision };
    const now = realEdits(project, overlay(before, changed));
    checkEdits(project, now);
    for (const file of changed) await repo.upsertFile(tx, id, file);

    // Did a planted flaw's code go in, or come out? Noted as it happens, because the final files
    // can't tell a flaw that was taken and fixed from one that was never used.
    for (const flaw of await repo.listFlaws(id, tx)) {
      if (flaw.had_before) continue;
      const present = hasFlawLines(project, flaw.flaw_id, now);
      const recorded = flaw.adopted_at !== null && flaw.removed_at === null;
      if (present !== recorded) await repo.setFlawPresent(tx, id, flaw.part, present);
    }
    return { revision: await repo.bumpRevision(tx, id) };
  });
}

// ── running the tests ───────────────────────────────────────────────────────────────

/** The parts whose tests a run includes: those reached so far, so an earlier one breaking shows. */
const partsReached = (project: RoundProject, current: string) =>
  project.parts.slice(0, project.parts.findIndex((p) => p.id === current) + 1).map((p) => p.id);

/** The round and its files as of one moment. */
async function snapshot(id: string, userId: string) {
  return withTransaction(async (tx) => {
    const round = await lockOpen(tx, id, userId, { late: false });
    const project = projectOf(round);
    return { round, project, edits: realEdits(project, await repo.listFiles(id, tx)) };
  });
}

const storableRun = (kind: "candidate" | "check", revision: number, edits: ProjectFile[], result: ProjectRunResult) => ({
  kind,
  revision,
  file_hashes: hashFiles(edits),
  stopped: result.stopped,
  results: result.tests.map(({ name, passed }) => ({ name, passed })),
  detail:
    kind === "candidate"
      ? result.tests.map(({ error, output }) => ({
          ...(error ? { error: storable(error) } : {}),
          ...(output ? { output: storable(output) } : {}),
        }))
      : null,
});

/** Run the visible tests on the saved files. */
export async function runVisibleTests(id: string, userId: string) {
  await ownRound(id, userId);
  const { round, project, edits } = await snapshot(id, userId);
  if ((await repo.countRuns(id)) >= MAX_RUNS) throw conflict("run_limit", `A round can have at most ${MAX_RUNS} test runs`);
  const parts = partsReached(project, round.current_part);
  const result = await runTests(buildProjectRun(project, edits, "visible", { parts }));
  const run = storableRun("candidate", round.revision, edits, result);
  const stored = await withTransaction(async (tx) => {
    await lockOpen(tx, id, userId, { late: true });
    await repo.dropRunDetail(tx, id);
    return repo.insertRun(tx, id, run);
  });
  return { run: runView(project, { ...run, ...stored }) };
}

// ── parts ───────────────────────────────────────────────────────────────────────────

/** Move on from `from`. Naming it means a double click can't skip a part. */
export async function nextPart(id: string, userId: string, from: string) {
  await ownRound(id, userId);
  await withTransaction(async (tx) => {
    const round = await lockOpen(tx, id, userId, { late: false });
    if (round.current_part !== from) {
      throw conflict("part_changed", "You've already moved on from that part", { currentPart: round.current_part });
    }
    const { parts } = projectOf(round);
    const next = parts[parts.findIndex((p) => p.id === from) + 1];
    if (!next) throw conflict("last_part", "This is the last part. Finish the round when you're done.");
    await repo.setPart(tx, id, next.id);
    await repo.insertPart(tx, id, next.id);
  });
  return getRound(id, userId);
}

// ── chat ────────────────────────────────────────────────────────────────────────────

export type ChatStream = { signal: AbortSignal; emit: (event: { type: "delta"; text: string }) => Promise<void> };
export type ChatTurnClaim = { id: string; userId: string; claim: string; message: string };

const chatBusy = () => conflict("chat_busy", "The assistant is still answering. Wait for that reply first.");

/**
 * Check a message and take the round's one chat slot, before the reply's stream opens, so these
 * failures are ordinary HTTP errors. The claim must then be passed to `answerChat`.
 */
export async function openChat(id: string, userId: string, message: string): Promise<ChatTurnClaim> {
  const round = await ownRound(id, userId);
  if (round.status !== "active") throw roundOver();
  if (round.past_end) throw timeUp();
  const closed = chatClosed(round);
  if (closed === "budget_used") {
    throw conflict("assistant_budget_used", "The assistant has used up its budget for this round and can't answer any more. You can still edit, run the tests and finish.");
  }
  if (closed) throw conflict("message_limit", "You've reached this round's message limit. You can still edit, run the tests and finish.");
  // Refuses a message or files the assistant can't take, before a claim or a stream exists.
  const project = projectOf(round);
  buildAssistantRequest(turnOf(round, project, realEdits(project, await repo.listFiles(id)), message));

  const claim = randomUUID();
  if (!(await repo.claimChat(id, claim, CHAT_LEASE_SECONDS))) throw chatBusy();
  return { id, userId, claim, message };
}

const turnOf = (
  round: RoundRow,
  project: RoundProject,
  edits: ProjectFile[],
  message: string,
  more: Partial<AssistantTurn> = {}
): AssistantTurn => ({
  sessionId: round.id,
  project,
  part: round.current_part,
  edits,
  history: [],
  message,
  servedFlaws: [],
  finishedParts: [],
  ...more,
});

/**
 * Stream one reply. The question and the reply are stored together once the reply is whole; if it
 * fails or the candidate leaves, neither is, and the message can be sent again. A planted flaw is
 * the exception: it's recorded before its code goes out and stays recorded.
 */
export async function answerChat(turn: ChatTurnClaim, stream: ChatStream) {
  const { id, claim } = turn;
  const timeout = AbortSignal.timeout(chatTimeoutMs());
  const signal = AbortSignal.any([stream.signal, timeout]);
  const renew = setInterval(() => void repo.renewChat(id, claim, CHAT_LEASE_SECONDS).catch(() => undefined), CHAT_RENEW_MS);
  try {
    return await withUsage(() => reply(turn, stream, signal), (usage) => charge(id, usage));
  } catch (err) {
    if (timeout.aborted && !stream.signal.aborted) {
      throw new DomainError(503, "The assistant took too long to answer. Try sending that again.", { retryable: true });
    }
    throw err;
  } finally {
    clearInterval(renew);
    // If the database is away, the claim lapses by itself.
    await repo.releaseChat(id, claim).catch(() => undefined);
  }
}

async function reply(turn: ChatTurnClaim, stream: ChatStream, signal: AbortSignal) {
  const { id, userId, claim, message } = turn;
  const askedAt = new Date();
  const { round, project, edits } = await untilAborted(snapshot(id, userId), signal);
  const part = round.current_part;
  const [messages, flaws] = await Promise.all([repo.listMessages(id), repo.listFlaws(id)]);
  const asked = turnOf(round, project, edits, message, {
    history: messages.map(({ role, content }) => ({ role, content })),
    servedFlaws: flaws.map((f) => f.flaw_id),
  });
  // Only a reply that could carry a flaw needs to know whether the part already works.
  if (buildAssistantRequest(asked).flaw && (await untilAborted(partWorks(round, project, edits), signal))) {
    asked.finishedParts = [part];
  }

  /** Lock the round and make sure this reply is still the one being written. */
  const stillOurs = async (tx: Queryable) => {
    await lockOpen(tx, id, userId, { late: true });
    if (!(await repo.holdsChat(tx, id, claim))) throw conflict("chat_lapsed", "This reply took too long and was given up on. Send the message again.");
  };

  const charged = usageSoFar().calls;
  let text: string;
  try {
    const answer = await askAssistant(asked, {
      signal,
      // A client that stops reading would otherwise hold the reply, and the slot, past its time.
      onDelta: (piece) => untilAborted(stream.emit({ type: "delta", text: piece }), signal),
      onFlawServed: (flawId) =>
        withTransaction(async (tx) => {
          await stillOurs(tx);
          const files = realEdits(project, await repo.listFiles(id, tx));
          const added = await repo.insertFlaw(tx, id, { part, flawId, hadBefore: hasFlawLines(project, flawId, files) });
          if (!added) throw chatBusy();
        }),
    });
    text = storable(answer.reply);
  } catch (err) {
    if (signal.aborted && usageSoFar().calls === charged) recordUsage({ calls: 1, costUsd: ABORTED_REPLY_USD });
    throw err;
  }

  return withTransaction(async (tx) => {
    await stillOurs(tx);
    const question = await repo.insertMessage(tx, id, { part, role: "user", content: storable(message), at: askedAt });
    const answer = await repo.insertMessage(tx, id, { part, role: "assistant", content: text, at: new Date() });
    return { question: messageView(question), reply: messageView(answer) };
  });
}

/** Do the part's visible tests pass on these files? Uses an earlier run of the same files if there is one. */
async function partWorks(round: RoundRow, project: RoundProject, edits: ProjectFile[]): Promise<boolean> {
  const part = round.current_part;
  const wanted = project.tests.filter((t) => t.part === part && !isHiddenTest(t)).map((t) => t.id);
  const passes = (results: Array<{ name: string; passed: boolean }>) =>
    wanted.every((name) => results.some((r) => r.name === name && r.passed));
  const now = hashFiles(edits);
  const known = (await repo.listRuns(round.id)).filter(
    (r) => sameFiles(r.file_hashes, now) && wanted.every((name) => r.results.some((t) => t.name === name))
  );
  // A run that was cut short proves nothing about the tests it didn't reach.
  const settled = known.find((r) => r.stopped === "done") ?? known.find((r) => passes(r.results));
  if (settled) return passes(settled.results);
  const result = await runTests(buildProjectRun(project, edits, "visible", { parts: [part] }));
  await withTransaction((tx) => repo.insertRun(tx, round.id, storableRun("check", round.revision, edits, result)));
  return passes(result.tests);
}

/** Settle with `work`, or reject as soon as the signal aborts, whichever is first. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  work.catch(() => undefined); // it may still fail after the abort won
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener("abort", stop));
}

// ── finishing ───────────────────────────────────────────────────────────────────────

/** End the round; scoring carries on in the background. Finishing again changes nothing. */
export async function finishRound(id: string, userId: string) {
  const round = await ownRound(id, userId);
  if (round.status === "active") await finishAndScore(id);
  return getRound(id, userId);
}

async function finishedRound(id: string, userId: string): Promise<RoundRow> {
  const round = await ownRound(id, userId);
  if (round.status === "active") throw conflict("round_active", "Finish the round first");
  return round;
}

export async function getReport(id: string, userId: string) {
  const round = await finishedRound(id, userId);
  projectOf(round);
  return reportView(round, await repo.listFlaws(id), canRetryGrading(round));
}

const canRetryGrading = (round: RoundRow) => round.scoring === "model_failed" && round.model_attempts < MAX_MODEL_ATTEMPTS;

/** Grade again after the model's part was given up on. The points from running code are kept. */
export async function retryGrading(id: string, userId: string) {
  await finishedRound(id, userId);
  if (await repo.retryModel(id, MAX_MODEL_ATTEMPTS)) void scoreRound(id);
  return getReport(id, userId);
}

export async function getReplay(id: string, userId: string) {
  const round = await finishedRound(id, userId);
  projectOf(round);
  const [files, parts, messages, runs, flaws] = await Promise.all([
    repo.listFiles(id),
    repo.listParts(id),
    repo.listMessages(id),
    repo.listRuns(id),
    repo.listFlaws(id),
  ]);
  return replayView({ round, files, parts, messages, runs, flaws });
}
