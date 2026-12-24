import { randomUUID } from "node:crypto";
import * as repo from "../repositories/ai-rounds.repository";
import type { RoundRow } from "../repositories/ai-rounds.repository";
import { buildProjectRun, loadProject, type RoundProject } from "./ai-round-projects";
import { firstChars, runTests } from "./ai-round-runs";
import {
  buildReport,
  codeFacts,
  communicationGrades,
  detectorFrom,
  needsGrades,
  realEdits,
  unifiedDiff,
  type CodeFacts,
  type FinalRuns,
  type Grades,
} from "./ai-round-scoring";
import { gradeCodingRound } from "./ai.service";
import type { ProjectFile, ProjectRunRequest, ProjectRunResult } from "./code-runner.client";
import { MAX_GRADE_CHAT_CHARS, MAX_GRADE_DIFF_CHARS } from "./limits";
import { withUsage, type Usage } from "./llm-usage";

/**
 * Scores finished rounds in the background (D-083): first by running code, then with the grading
 * model. Each step is stored when it's done, so an outage or a crash costs only the step it hit:
 * the claim lapses and the sweep, on any instance, carries on from there. Nothing here runs
 * inside a transaction, and only the claim's holder can store a result, so a round gets one score.
 */

/** Work saved a little after the end still counts, as in timed assessments. */
export const GRACE_SECONDS = 30;
/** Longer than any single step below: a run waits at most 90 s for a sandbox. */
const LEASE_SECONDS = 150;
const GRADE_TIMEOUT_MS = 90_000;
/** Then the model's part is given up on until the candidate asks again. */
const AUTO_MODEL_ATTEMPTS = 3;
export const MAX_MODEL_ATTEMPTS = 8;
const backoffSeconds = (attempts: number) => Math.min(600, 15 * 2 ** attempts);

const log = (level: "info" | "warn", event: string, fields: Record<string, unknown>) =>
  console[level](JSON.stringify({ level, event, ...fields }));

/** Charge model calls to the round; never fails the operation. */
export async function charge(roundId: string, usage: Usage) {
  try {
    await repo.addUsage(roundId, usage.calls, usage.costUsd);
  } catch (err) {
    log("warn", "usage_not_recorded", { roundId, ...usage, message: String(err) });
  }
}

/** The claim lapsed and another instance took the job over. */
class ClaimLost extends Error {}

/** Score a round if it needs it and nobody else is. Never rejects. */
export async function scoreRound(id: string): Promise<void> {
  const claim = randomUUID();
  let stage: "code" | "model" = "code";
  let attempts = 0;
  try {
    const round = await repo.claimScoring(id, claim, LEASE_SECONDS, GRACE_SECONDS);
    if (!round) return;
    const project = loadProject(round.project_slug);
    if (!project) throw new Error(`Project ${round.project_slug} is no longer available`);

    let facts = round.code_facts as CodeFacts | null;
    if (round.scoring === "code" || !facts) {
      attempts = round.score_attempts;
      facts = await runCode(round, project, claim);
      const wanted = needsGrades(facts);
      const next = wanted.quality || wanted.communication ? "model" : "done";
      const report = buildReport(project, facts, null);
      if (!(await repo.saveCodeScore(id, claim, { facts, report, score: report.total, next }))) throw new ClaimLost();
      if (next === "done") return void (await repo.releaseScoring(id, claim));
    }

    stage = "model";
    attempts = round.model_attempts;
    if (!(await repo.renewScoring(id, claim, LEASE_SECONDS))) throw new ClaimLost();
    const grades = await withUsage(() => gradeRound(round, project, facts!), (usage) => charge(id, usage));
    const report = buildReport(project, facts, grades);
    if (!(await repo.saveModelScore(id, claim, { grades, report, score: report.total! }))) throw new ClaimLost();
    await repo.releaseScoring(id, claim);
    log("info", "ai_round_scored", { roundId: id, score: report.total });
  } catch (err) {
    log("warn", "ai_round_scoring_failed", { roundId: id, stage, attempts, message: err instanceof Error ? err.message : String(err) });
    if (err instanceof ClaimLost) return;
    const giveUp = stage === "model" && attempts + 1 >= AUTO_MODEL_ATTEMPTS;
    // If the database is what failed, the claim lapses by itself.
    await repo.failScoring(id, claim, { stage, giveUp, retrySeconds: backoffSeconds(attempts) }).catch(() => undefined);
  }
}

async function runCode(round: RoundRow, project: RoundProject, claim: string): Promise<CodeFacts> {
  const [files, runs, flaws, messages] = await Promise.all([
    repo.listFiles(round.id),
    repo.listRuns(round.id),
    repo.listFlaws(round.id),
    repo.listMessages(round.id),
  ]);
  const edits = realEdits(project, files);
  const run = async (request: ProjectRunRequest) => {
    if (!(await repo.renewScoring(round.id, claim, LEASE_SECONDS))) throw new ClaimLost();
    return runTests(request);
  };

  // Each part's suites are their own runs, so an endless loop in one part can't use up another's time.
  const finalRuns: FinalRuns = {};
  for (const { id: part } of project.parts) {
    const suite = async (name: "visible" | "hidden"): Promise<ProjectRunResult> => {
      const request = buildProjectRun(project, edits, name, { parts: [part] });
      const first = await run(request);
      // Cut short: once more, in case the machine was busy, before a test is held to have failed.
      return first.stopped === "done" ? first : run(request);
    };
    const visible = await suite("visible");
    const hidden = await suite("hidden");
    const served = flaws.find((f) => f.part === part);
    const flaw = served && project.flaws.find((f) => f.id === served.flaw_id);
    finalRuns[part] = { visible, hidden, detector: flaw ? detectorFrom(flaw, hidden) ?? (await alone(flaw.detector)) : null };
  }
  /** A detector its suite never got to, on its own. */
  async function alone(detector: string) {
    const result = await run(buildProjectRun(project, edits, "hidden", { only: [detector] }));
    return result.tests[0].passed ? "pass" : result.stopped === "done" ? "fail" : "unknown";
  }

  return codeFacts({
    project,
    edits,
    finalRuns,
    candidateRuns: runs.filter((r) => r.kind === "candidate").map((r) => ({ fileHashes: r.file_hashes, results: r.results })),
    flaws: flaws
      .filter((f) => project.flaws.some((x) => x.id === f.flaw_id))
      .map((f) => ({ part: f.part, flawId: f.flaw_id, hadBefore: f.had_before, adopted: f.adopted_at !== null })),
    messages: messages.filter((m) => m.role === "user").length,
  });
}

async function gradeRound(round: RoundRow, project: RoundProject, facts: CodeFacts): Promise<Grades> {
  const [files, messages, parts] = await Promise.all([repo.listFiles(round.id), repo.listMessages(round.id), repo.listParts(round.id)]);
  const request = gradeRequest(project, realEdits(project, files), messages, parts.map((p) => p.part), facts);
  const { quality, communication } = await gradeCodingRound(request, AbortSignal.timeout(GRADE_TIMEOUT_MS));
  return {
    quality: quality ?? null,
    communication: needsGrades(facts).communication ? communicationGrades(communication ?? null, messages, project.language) : null,
  };
}

type ChatMessage = { role: "user" | "assistant"; part: string; content: string };

/**
 * What the grading model is told: the briefs, the change and the chat. Not the hidden tests, not
 * the flaws or that any were served, and none of the other points.
 */
export function gradeRequest(
  project: RoundProject,
  edits: ProjectFile[],
  messages: ChatMessage[],
  reached: string[],
  facts: CodeFacts
): Parameters<typeof gradeCodingRound>[0] {
  return {
    language: project.language,
    project_title: project.title,
    parts: project.parts.filter((p) => reached.includes(p.id)).map(({ title, brief }) => ({ title, brief })),
    diff: needsGrades(facts).quality ? unifiedDiff(project, edits, MAX_GRADE_DIFF_CHARS) : "",
    chat: chatForGrading(messages),
  };
}

const MAX_CANDIDATE_CHARS = 2_000;
const MAX_ASSISTANT_CHARS = 700;
const cut = (text: string, max: number) => (text.length > max ? `${firstChars(text, max)} [cut]` : text);

/** The latest messages that fit. The assistant's code is left out: it isn't what's being judged. */
function chatForGrading(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let chars = 0;
  for (const m of [...messages].reverse()) {
    const content =
      m.role === "user"
        ? cut(m.content, MAX_CANDIDATE_CHARS)
        : cut(m.content.replace(/^[^\S\n]*(`{3,})[^\n]*\n[\s\S]*?^[^\S\n]*\1`*[^\S\n]*$/gm, "[code]"), MAX_ASSISTANT_CHARS);
    chars += content.length;
    if (chars > MAX_GRADE_CHAT_CHARS) break;
    out.unshift({ role: m.role, part: m.part, content });
  }
  return out;
}

// ── the sweep ───────────────────────────────────────────────────────────────────────

const SCORE_PER_SWEEP = 5;

/** Finish rounds whose time ran out, whether or not anyone comes back, then score what's waiting. */
export async function sweepRounds(): Promise<void> {
  for (const id of await repo.finishOverdue(GRACE_SECONDS)) log("info", "ai_round_time_up", { roundId: id });
  for (const id of await repo.listUnscored(SCORE_PER_SWEEP)) await scoreRound(id);
}

export function startRoundSweep(everyMs = Number(process.env.AI_ROUND_SWEEP_MS) || 15_000): { stop: () => void } {
  let running = false;
  const timer = setInterval(() => {
    if (running) return; // scoring can take longer than the interval
    running = true;
    sweepRounds()
      .catch((err) => log("warn", "ai_round_sweep_failed", { message: err instanceof Error ? err.message : String(err) }))
      .finally(() => (running = false));
  }, everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
