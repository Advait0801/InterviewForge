import type { FileRow, FlawRow, MessageRow, RoundRow, RunRow, ScoringStage } from "../repositories/ai-rounds.repository";
import { isHiddenTest, listProjects, loadProject, type RoundProject } from "./ai-round-projects";
import { realEdits, type Category, type FlawOutcome, type ScoreReport } from "./ai-round-scoring";

/**
 * Everything a client is shown about a coding round (D-083), built field by field. A loaded
 * project holds the hidden tests and every planted flaw, and a stored round holds which one was
 * served, so neither may be spread or returned; a field added to them stays private until it's
 * added here on purpose. While a round is active, nothing here mentions flaws, hidden tests or
 * cost. ai-rounds.routes.test.ts seeds CANARY into the private fields.
 */
export const ROUND_MINUTES = 60;
export const DISCLOSURE =
  "The assistant can be wrong, sometimes convincingly. Read what it gives you, run the tests, and think about the cases they don't cover: checking its work is part of your score.";

const iso = (at: Date | string) => new Date(at).toISOString();
const isoOrNull = (at: Date | string | null) => (at === null ? null : iso(at));

function project(slug: string): RoundProject {
  const found = loadProject(slug);
  if (!found) throw new Error(`Project ${slug} is no longer available`);
  return found;
}

/** An old round stays listed when its project has been withdrawn. */
const projectName = (slug: string) => ({ slug, title: loadProject(slug)?.title ?? slug });

export function projectList() {
  return {
    disclosure: DISCLOSURE,
    projects: listProjects().map((slug) => {
      const p = project(slug);
      return {
        slug: p.slug,
        title: p.title,
        language: p.language,
        durationMinutes: ROUND_MINUTES,
        parts: p.parts.map(({ id, title }) => ({ id, title })),
      };
    }),
  };
}

const SCORING: Record<ScoringStage, "running_tests" | "grading" | "grading_failed" | "done"> = {
  code: "running_tests",
  model: "grading",
  model_failed: "grading_failed",
  done: "done",
};

const summary = (r: RoundRow) => ({
  id: r.id,
  project: projectName(r.project_slug),
  status: r.status,
  startedAt: iso(r.started_at),
  endsAt: iso(r.ends_at),
  finishedAt: isoOrNull(r.finished_at),
  finishReason: r.finish_reason,
  scoring: r.scoring && SCORING[r.scoring],
  score: r.score,
});

export const roundList = (rounds: RoundRow[]) => ({ rounds: rounds.map(summary) });

export const messageView = (m: MessageRow) => ({ id: String(m.id), part: m.part, role: m.role, content: m.content, at: iso(m.created_at) });

export function runView(p: RoundProject, run: Omit<RunRow, "file_hashes" | "kind">) {
  const visible = new Map(p.tests.filter((t) => !isHiddenTest(t)).map((t) => [t.id, t.part]));
  const tests = run.results.flatMap(({ name, passed }, i) => {
    const part = visible.get(name);
    if (!part) return [];
    const { error, output } = run.detail?.[i] ?? {};
    return [{ name, part, passed, ...(error ? { error } : {}), ...(output ? { output } : {}) }];
  });
  return {
    id: String(run.id),
    revision: run.revision,
    at: iso(run.created_at),
    stopped: run.stopped,
    passed: tests.length > 0 && tests.every((t) => t.passed),
    tests,
  };
}

/** Why the chat won't answer for the rest of the round, if it won't. */
export type ChatClosed = "budget_used" | "message_limit" | "round_over" | null;

export function roundView(input: {
  round: RoundRow;
  files: FileRow[];
  parts: Array<{ part: string; started_at: Date | string }>;
  messages: MessageRow[];
  runs: RunRow[];
  chatClosed: ChatClosed;
}) {
  const { round } = input;
  const p = project(round.project_slug);
  const reached = new Map(input.parts.map((x) => [x.part, x.started_at]));
  const mine = new Map(input.files.map((f) => [f.path, f.content]));
  const editable = new Set(p.editable);
  const candidateRuns = input.runs.filter((r) => r.kind === "candidate");
  const lastRun = candidateRuns[candidateRuns.length - 1];
  return {
    ...summary(round),
    language: p.language,
    disclosure: DISCLOSURE,
    remainingMs: round.status === "active" ? Math.round(round.remaining_ms) : 0,
    revision: round.revision,
    currentPart: round.current_part,
    // A part's brief is given when it's reached.
    parts: p.parts.map(({ id, title, brief }) => {
      const startedAt = reached.get(id);
      return { id, title, brief: startedAt ? brief : null, startedAt: startedAt ? iso(startedAt) : null };
    }),
    files: [
      ...p.starter.map(({ path, content }) => ({ path, content: mine.get(path) ?? content, editable: editable.has(path) })),
      ...p.visibleTestFiles.map(({ path, content }) => ({ path, content, editable: false })),
    ],
    messages: input.messages.map(messageView),
    lastRun: lastRun ? runView(p, lastRun) : null,
    chat: { busy: round.status === "active" && round.chat_busy, closed: round.status === "active" ? input.chatClosed : ("round_over" as const) },
  };
}

const CATEGORY_TITLES: Record<Category, string> = {
  problemSolving: "Problem solving",
  verification: "Verification",
  codeQuality: "Code quality",
  communication: "Communication",
};

/** Only for a finished round: from here on the flaws that were served are revealed. */
export function reportView(round: RoundRow, flaws: FlawRow[], canRetry: boolean) {
  const p = project(round.project_slug);
  const report = round.report as ScoreReport | null;
  const outcomes = new Map((report?.flaws ?? []).map((f) => [f.flawId, f]));
  return {
    ...summary(round),
    canRetryGrading: canRetry,
    points: report ? report.points : null,
    outOf: report ? report.outOf : null,
    categories: report
      ? (Object.keys(CATEGORY_TITLES) as Category[]).map((id) => {
          const c = report.categories[id];
          return {
            id,
            title: CATEGORY_TITLES[id],
            points: c.points,
            max: c.max,
            counted: c.counted,
            note: c.note,
            items: c.items.map((i) => ({
              label: i.label,
              part: i.part ?? null,
              points: i.points,
              max: i.max,
              reason: i.reason,
              quote: i.quote ?? null,
            })),
          };
        })
      : [],
    assistantMistakes: flaws.flatMap((f) => {
      const known = p.flaws.find((x) => x.id === f.flaw_id);
      if (!known) return [];
      const outcome = outcomes.get(f.flaw_id);
      return [
        {
          part: f.part,
          description: known.summary,
          outcome: (outcome?.outcome ?? null) as FlawOutcome | null,
          reason: outcome?.reason ?? "",
          offsetSeconds: offset(round, f.served_at),
        },
      ];
    }),
  };
}

const offset = (round: RoundRow, at: Date | string) =>
  Math.max(0, Math.round((new Date(at).getTime() - new Date(round.started_at).getTime()) / 1000));

type ReplayEvent =
  | { type: "part_started"; part: string; title: string }
  | { type: "message"; role: "user" | "assistant"; part: string; text: string }
  | { type: "run"; passed: number; total: number; failing: string[]; stopped: RunRow["stopped"] }
  | { type: "mistake_given" | "mistake_used" | "mistake_removed"; part: string; description: string }
  | { type: "finished"; reason: "finished" | "time_up" };

/** The finished round as a timeline, for its owner. */
export function replayView(input: {
  round: RoundRow;
  files: FileRow[];
  parts: Array<{ part: string; started_at: Date | string }>;
  messages: MessageRow[];
  runs: RunRow[];
  flaws: FlawRow[];
}) {
  const { round } = input;
  const p = project(round.project_slug);
  const visible = new Set(p.tests.filter((t) => !isHiddenTest(t)).map((t) => t.id));
  const timed: Array<{ at: Date | string; event: ReplayEvent }> = [
    ...input.parts.map((x) => ({
      at: x.started_at,
      event: { type: "part_started" as const, part: x.part, title: p.parts.find((q) => q.id === x.part)?.title ?? x.part },
    })),
    ...input.messages.map((m) => ({ at: m.created_at, event: { type: "message" as const, role: m.role, part: m.part, text: m.content } })),
    ...input.runs
      .filter((r) => r.kind === "candidate")
      .map((r) => {
        const results = r.results.filter((t) => visible.has(t.name));
        const failing = results.filter((t) => !t.passed).map((t) => t.name);
        return {
          at: r.created_at,
          event: { type: "run" as const, passed: results.length - failing.length, total: results.length, failing, stopped: r.stopped },
        };
      }),
    ...input.flaws.flatMap((f) => {
      const known = p.flaws.find((x) => x.id === f.flaw_id);
      if (!known) return [];
      const step = (type: "mistake_given" | "mistake_used" | "mistake_removed", at: Date | string | null) =>
        at === null ? [] : [{ at, event: { type, part: f.part, description: known.summary } }];
      return [...step("mistake_given", f.served_at), ...step("mistake_used", f.adopted_at), ...step("mistake_removed", f.removed_at)];
    }),
    ...(round.finished_at && round.finish_reason
      ? [{ at: round.finished_at, event: { type: "finished" as const, reason: round.finish_reason } }]
      : []),
  ];
  return {
    ...summary(round),
    durationSeconds: round.finished_at ? offset(round, round.finished_at) : 0,
    events: timed
      .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
      .map(({ at, event }) => ({ offsetSeconds: offset(round, at), ...event })),
    changedFiles: realEdits(p, input.files).map(({ path, content }) => ({ path, content })),
  };
}
