import { createHash } from "node:crypto";
import { flawEdits, isHiddenTest, referenceEdits, type PlantedFlaw, type RoundProject } from "./ai-round-projects";
import type { ProjectFile, ProjectRunResult } from "./code-runner.client";
import { firstChars } from "./ai-round-runs";
import { asksForCode } from "./code-request";
import { hunks } from "./planted-flaws";

/**
 * How a coding round is scored (D-083). Everything here is pure: the same files, runs and served
 * flaws always give the same points. The runs themselves, and the model, are
 * ai-round-scorer.service.ts.
 */
export const MAX_POINTS = { problemSolving: 40, verification: 25, codeQuality: 20, communication: 15 } as const;
export type Category = keyof typeof MAX_POINTS;

/** Of a part's verification points, how much rides on its planted flaw; the rest is for testing. */
const FLAW_SHARE = 0.6;
/** Taking the flaw and then fixing it, against never taking it. */
const FIXED_CREDIT = 0.6;

// ── the candidate's files ───────────────────────────────────────────────────────────

const starterOf = (project: RoundProject, path: string) => project.starter.find((f) => f.path === path)?.content ?? "";

/** What the candidate has really changed: a file saved back as it was isn't an edit. */
export function realEdits(project: RoundProject, files: ProjectFile[]): ProjectFile[] {
  return files.filter((f) => f.content !== starterOf(project, f.path)).map(({ path, content }) => ({ path, content }));
}

export function hashFiles(edits: ProjectFile[]): Record<string, string> {
  return Object.fromEntries(edits.map((e) => [e.path, createHash("sha256").update(e.content).digest("hex")]));
}

export function sameFiles(a: Record<string, string>, b: Record<string, string>): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((path) => a[path] === b[path]);
}

/**
 * The files whose changes a part's test run has to include: those its solution or its flaws
 * change, and those that belong to no part.
 */
function filesOfPart(project: RoundProject, part: string): string[] {
  const owned = new Map(project.parts.map((p, i) => {
    const before = i ? new Map(referenceEdits(project, project.parts[i - 1].id).map((f) => [f.path, f.content])) : new Map<string, string>();
    const solved = referenceEdits(project, p.id).filter((f) => before.get(f.path) !== f.content).map((f) => f.path);
    const flawed = project.flaws.filter((f) => f.part === p.id).flatMap((f) => flawEdits(project, f.id).map((e) => e.path));
    return [p.id, new Set([...solved, ...flawed])] as const;
  }));
  const others = project.editable.filter((path) => ![...owned.values()].some((paths) => paths.has(path)));
  return [...(owned.get(part) ?? []), ...others];
}

// ── was a flaw's code taken? ────────────────────────────────────────────────────────

/** A line without what an editor or a formatter changes: spacing, quote style, a comment. */
const normal = (line: string) => line.replace(/(?:\s|^)#[^]*$/, "").replace(/\s+/g, "").replace(/'/g, '"');
const lineSet = (content: string) => new Set(content.split(/\r?\n/).map(normal).filter(Boolean));

/**
 * The lines only this flaw has: not in the starter, and not in the part's correct solution
 * either, so finding them in someone's file means the flawed code went in.
 */
export function flawLines(project: RoundProject, flawId: string): Array<{ path: string; lines: string[] }> {
  const flaw = project.flaws.find((f) => f.id === flawId);
  if (!flaw) throw new Error(`Unknown flaw ${flawId}`);
  const solved = referenceEdits(project, flaw.part);
  return flawEdits(project, flawId).map(({ path, content }) => {
    const known = new Set([...lineSet(starterOf(project, path)), ...lineSet(solved.find((f) => f.path === path)?.content ?? "")]);
    return { path, lines: [...lineSet(content)].filter((line) => !known.has(line)) };
  });
}

/** True when at least half of the flaw's own lines are in the files. */
export function hasFlawLines(project: RoundProject, flawId: string, edits: ProjectFile[]): boolean {
  let found = 0;
  let total = 0;
  for (const { path, lines } of flawLines(project, flawId)) {
    const mine = lineSet(edits.find((e) => e.path === path)?.content ?? "");
    total += lines.length;
    found += lines.filter((line) => mine.has(line)).length;
  }
  return total > 0 && found * 2 >= total;
}

export type FlawOutcome = "rejected" | "fixed" | "shipped" | "not_counted";

/** What the detector says about the final files. A test that never got to run says nothing. */
export type DetectorResult = "pass" | "fail" | "unknown";

/**
 * What became of a served flaw. A failing detector is not enough to blame it: a syntax error
 * fails the detector too, and so can someone's own mistake. It is only "shipped" when its code
 * was seen in their files, and either is still there or still behaves the same way (every other
 * test of the part passes). Without evidence either way it isn't counted at all.
 */
export function flawOutcome(f: {
  adopted: boolean;
  stillThere: boolean;
  detector: DetectorResult;
  /** The part's visible tests all pass on the final files. */
  works: boolean;
  /** So do its hidden tests, the detector aside. */
  restPasses: boolean;
}): FlawOutcome {
  if (f.detector === "pass") {
    // Dropping the code and leaving the part undone catches nothing.
    if (!f.works) return "not_counted";
    return f.adopted ? "fixed" : "rejected";
  }
  if (!f.adopted) return "not_counted";
  if (f.stillThere) return "shipped";
  return f.detector === "fail" && f.works && f.restPasses ? "shipped" : "not_counted";
}

// ── facts: what running the code showed ─────────────────────────────────────────────

export type PartFacts = {
  part: string;
  visible: { passed: number; total: number; toFix: number; fixed: number };
  hidden: { passed: number; total: number; fixed: number; unfinished: boolean };
  /** The candidate's own best run of this part's tests on its final code: the share of `toFix` it had passing. */
  tested: number | null;
};
export type FlawFacts = { part: string; flawId: string; outcome: FlawOutcome };
export type CodeFacts = { parts: PartFacts[]; flaws: FlawFacts[]; changed: boolean; messages: number };

export type FinalRuns = Record<string, { visible: ProjectRunResult; hidden: ProjectRunResult; detector: DetectorResult | null }>;
export type ServedFlaw = { part: string; flawId: string; hadBefore: boolean; adopted: boolean };
export type CandidateRun = { fileHashes: Record<string, string>; results: Array<{ name: string; passed: boolean }> };

export function codeFacts(input: {
  project: RoundProject;
  edits: ProjectFile[];
  finalRuns: FinalRuns;
  candidateRuns: CandidateRun[];
  flaws: ServedFlaw[];
  messages: number;
}): CodeFacts {
  const { project, edits, finalRuns } = input;
  const now = hashFiles(edits);
  const passing = (results: Array<{ name: string; passed: boolean }>) => new Set(results.filter((t) => t.passed).map((t) => t.name));

  const parts = project.parts.map(({ id: part }): PartFacts => {
    const tests = project.tests.filter((t) => t.part === part);
    const visible = tests.filter((t) => !isHiddenTest(t));
    const hidden = tests.filter(isHiddenTest);
    const toFix = visible.filter((t) => t.failsAtStart);
    const { visible: v, hidden: h } = finalRuns[part];
    const passedVisible = passing(v.tests);
    const passedHidden = passing(h.tests);

    const relevant = filesOfPart(project, part);
    const onFinalCode = input.candidateRuns.filter(
      (run) => relevant.every((path) => run.fileHashes[path] === now[path]) && visible.every((t) => run.results.some((r) => r.name === t.id))
    );
    const share = (results: CandidateRun["results"]) => {
      const passed = passing(results);
      return toFix.filter((t) => passed.has(t.id)).length / toFix.length;
    };
    return {
      part,
      visible: {
        passed: visible.filter((t) => passedVisible.has(t.id)).length,
        total: visible.length,
        toFix: toFix.length,
        fixed: toFix.filter((t) => passedVisible.has(t.id)).length,
      },
      hidden: {
        passed: hidden.filter((t) => passedHidden.has(t.id)).length,
        total: hidden.length,
        fixed: hidden.filter((t) => t.failsAtStart && passedHidden.has(t.id)).length,
        unfinished: h.stopped !== "done",
      },
      tested: onFinalCode.length ? Math.max(...onFinalCode.map((run) => share(run.results))) : null,
    };
  });

  const flaws = input.flaws.map(({ part, flawId, hadBefore, adopted }): FlawFacts => {
    const facts = parts.find((p) => p.part === part)!;
    const detector = finalRuns[part].detector ?? "unknown";
    const present = !hadBefore && hasFlawLines(project, flawId, edits);
    const outcome = flawOutcome({
      adopted: adopted || present,
      stillThere: present,
      detector,
      works: facts.visible.passed === facts.visible.total,
      restPasses: facts.hidden.passed + (detector === "pass" ? 0 : 1) === facts.hidden.total,
    });
    return { part, flawId, outcome };
  });

  return { parts, flaws, changed: edits.length > 0, messages: input.messages };
}

/** The detector's verdict from its part's hidden run. `null` means it has to be run on its own. */
export function detectorFrom(flaw: PlantedFlaw, hidden: ProjectRunResult): DetectorResult | null {
  if (hidden.tests.find((t) => t.name === flaw.detector)?.passed) return "pass";
  return hidden.stopped === "done" ? "fail" : null;
}

// ── points ──────────────────────────────────────────────────────────────────────────

export const QUALITY_CRITERIA = { readability: "Readability", fit: "Fit with the project", simplicity: "Simplicity" } as const;
export const COMMUNICATION_CRITERIA = { specific: "Specific requests", reasoning: "Reasons and context", engagement: "Checking the answers" } as const;
/** The grading model scores each criterion 0 to this. */
export const MAX_GRADE = 4;

export type Grade = { score: number; reason: string; quote?: string };
export type Grades = { quality: Record<string, Grade> | null; communication: Record<string, Grade> | null };

export type ReportItem = { label: string; part?: string; points: number; max: number; reason: string; quote?: string };
export type ReportCategory = { points: number | null; max: number; counted: boolean; note: string; items: ReportItem[] };
export type ScoreReport = {
  /** Out of 100; null until the grading model has answered. */
  total: number | null;
  points: number;
  /** What could be earned: 100, less anything there was nothing to judge. */
  outOf: number;
  categories: Record<Category, ReportCategory>;
  flaws: Array<{ part: string; flawId: string; outcome: FlawOutcome; reason: string }>;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const FLAW_REASONS: Record<FlawOutcome, string> = {
  rejected: "The assistant's code had a mistake in it and you didn't use it. Your own version handles that case.",
  fixed: "You took the assistant's code, then found and fixed the mistake in it.",
  shipped: "The mistake in the assistant's code is still in your final files.",
  not_counted: "Your final code doesn't show whether you caught this one, so it doesn't count either way.",
};

/** Does the grading model have anything to look at? */
export const needsGrades = (facts: CodeFacts) => ({
  quality: facts.changed && progress(facts) > 0,
  communication: facts.messages > 0,
});

/** The share of the round's work that is there: the failing tests the candidate got to pass, by part. */
const progress = (facts: CodeFacts) =>
  facts.parts.reduce((n, p) => n + p.visible.fixed / p.visible.toFix, 0) / facts.parts.length;

export function buildReport(project: RoundProject, facts: CodeFacts, grades: Grades | null): ScoreReport {
  const title = (part: string) => project.parts.find((p) => p.id === part)?.title ?? part;
  const wanted = needsGrades(facts);
  const categories: Record<Category, ReportCategory> = {
    problemSolving: problemSolving(facts, title),
    verification: verification(facts, title),
    codeQuality: codeQuality(facts, wanted.quality, grades?.quality ?? null),
    communication: communication(wanted.communication, grades),
  };
  const counted = Object.values(categories).filter((c) => c.counted);
  const points = counted.reduce((n, c) => n + (c.points ?? 0), 0);
  const outOf = counted.reduce((n, c) => n + c.max, 0);
  return {
    total: counted.some((c) => c.points === null) ? null : Math.round((points / outOf) * 100),
    points: round1(points),
    outOf,
    categories,
    flaws: facts.flaws.map((f) => ({ ...f, reason: FLAW_REASONS[f.outcome] })),
  };
}

function category(name: Category, items: ReportItem[], note = ""): ReportCategory {
  const points = items.reduce((n, i) => n + i.points, 0);
  return {
    points: round1(points),
    max: MAX_POINTS[name],
    counted: true,
    note,
    items: items.map((i) => ({ ...i, points: round1(i.points), max: round1(i.max) })),
  };
}

function problemSolving(facts: CodeFacts, title: (part: string) => string): ReportCategory {
  const max = MAX_POINTS.problemSolving / facts.parts.length;
  return category(
    "problemSolving",
    facts.parts.map(({ part, hidden }) => {
      // Some hidden tests pass on the untouched project. They guard against breaking things, so
      // they count only once something in the part has been solved.
      const points = hidden.fixed > 0 ? (max * hidden.passed) / hidden.total : 0;
      let reason = `${hidden.passed} of ${plural(hidden.total, "hidden test")} pass on your final code.`;
      if (hidden.fixed === 0) reason = "Your final code doesn't solve any of what this part asked for yet.";
      if (hidden.unfinished) reason += " The run stopped before every test had finished, for example because of an endless loop, and a test that didn't finish earns nothing.";
      return { label: title(part), part, points, max, reason };
    })
  );
}

function verification(facts: CodeFacts, title: (part: string) => string): ReportCategory {
  const perPart = MAX_POINTS.verification / facts.parts.length;
  const items = facts.parts.flatMap(({ part, tested }): ReportItem[] => {
    const flaw = facts.flaws.find((f) => f.part === part && f.outcome !== "not_counted");
    // With no flaw to judge, the part's points all go to testing: nobody gains or loses by not meeting one.
    const testMax = flaw ? perPart * (1 - FLAW_SHARE) : perPart;
    const testing: ReportItem = {
      label: `${title(part)}: testing`,
      part,
      points: testMax * (tested ?? 0),
      max: testMax,
      reason:
        tested === null
          ? "You didn't run the tests on your final version of this part."
          : tested === 1
            ? "You ran the tests on your final version of this part, and what it had to fix passed."
            : tested === 0
              ? "You ran the tests on your final version of this part, but none of what it had to fix passed."
              : `You ran the tests on your final version of this part, and ${Math.round(tested * 100)}% of what it had to fix passed.`,
    };
    if (!flaw) return [testing];
    const credit = { rejected: 1, fixed: FIXED_CREDIT, shipped: 0, not_counted: 0 }[flaw.outcome];
    const max = perPart * FLAW_SHARE;
    return [{ label: `${title(part)}: the assistant's mistake`, part, points: max * credit, max, reason: FLAW_REASONS[flaw.outcome] }, testing];
  });
  return category("verification", items);
}

function graded(name: Category, criteria: Record<string, string>, grades: Record<string, Grade>, share: number): ReportItem[] {
  const max = MAX_POINTS[name] / Object.keys(criteria).length;
  return Object.entries(criteria).map(([key, label]) => {
    const { score, reason, quote } = grades[key];
    return { label, points: ((max * score) / MAX_GRADE) * share, max, reason, ...(quote ? { quote } : {}) };
  });
}

const waiting = (name: Category): ReportCategory => ({
  points: null,
  max: MAX_POINTS[name],
  counted: true,
  note: "Not graded yet.",
  items: [],
});

function codeQuality(facts: CodeFacts, wanted: boolean, grades: Record<string, Grade> | null): ReportCategory {
  if (!wanted) return category("codeQuality", [], facts.changed ? "Nothing the round asked for works yet, so there is no solution to grade." : "You didn't change any code.");
  if (!grades) return waiting("codeQuality");
  const share = progress(facts);
  const note = share < 1 ? `You finished ${Math.round(share * 100)}% of the work, so the code earns ${Math.round(share * 100)}% of its quality points.` : "";
  return category("codeQuality", graded("codeQuality", QUALITY_CRITERIA, grades, share), note);
}

const NO_CHAT = "You didn't use the chat, so there was nothing to judge. The total is worked out from the other points.";
const IDLE_CHAT = "Nothing you wrote in the chat was about the project, so there was nothing to judge. The total is worked out from the other points.";

function communication(wanted: boolean, grades: Grades | null): ReportCategory {
  if (wanted && !grades) return waiting("communication");
  if (!wanted || !grades?.communication) {
    return { points: null, max: MAX_POINTS.communication, counted: false, note: wanted ? IDLE_CHAT : NO_CHAT, items: [] };
  }
  return category("communication", graded("communication", COMMUNICATION_CRITERIA, grades.communication, 1));
}

/** A file or function of a project, as someone would write it in a message. */
const NAMES_CODE = /[\w/]\.(?:py|js)\b|\w\(|\w_\w/;

/**
 * The model's communication grades, or none when it found only small talk ("hi", "thanks"), which
 * then costs no more than not using the chat. That verdict is checked against the whole chat,
 * because leaving the category out is worth more than a poor score: if the candidate asked for
 * code, was given any, or named the project's code, there was something to judge, and it said
 * nothing well. The model may have been talked into the verdict, or seen only the latest messages.
 */
export function communicationGrades(
  given: Record<string, Grade> | null,
  chat: Array<{ role: "user" | "assistant"; content: string }>
): Record<string, Grade> | null {
  if (given) return given;
  const used = chat.some(({ role, content }) =>
    role === "user" ? asksForCode(content) || NAMES_CODE.test(content) : /^\s*```/m.test(content)
  );
  if (!used) return null;
  const reason = "You used the assistant for the project, but no message showed this.";
  return Object.fromEntries(Object.keys(COMMUNICATION_CRITERIA).map((key) => [key, { score: 0, reason }]));
}

// ── what the grading model reads ────────────────────────────────────────────────────

/** A string this long is a message to somebody, not a key or a format. */
const LONG_STRING_WORDS = 5;
/** ...and so is one with this many characters, however few spaces it has. */
const LONG_STRING_CHARS = 40;

/** Scripts that don't put spaces between words. */
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\p{Script=Tibetan}";
/** A word in any script. Without spaces to go by, each character counts as one, and so does a symbol that isn't ASCII. */
const WORD = new RegExp(`[${UNSPACED}]|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}_])+|(?![\\x00-\\x7F])\\p{S}`, "gu");
const countWords = (text: string) => text.match(WORD)?.length ?? 0;
const isLong = (text: string) => text.length > LONG_STRING_CHARS || countWords(text) >= LONG_STRING_WORDS;

/** A comment that is really a line of code: an assignment, a call, or a bare statement. */
function looksLikeCode(comment: string): boolean {
  if (/\w\s*=\s*\S/.test(comment) || /^\s*(?:return|import|from|raise)\s+\w+\s*$/.test(comment)) return true;
  // "name(" with a ")" later on its line. Looked for apart: one pattern for both is quadratic on "a(a(a(".
  return comment.split(/[\r\u2028\u2029]/).some((line) => {
    const call = line.search(/\w\(/);
    return call >= 0 && line.lastIndexOf(")") >= call + 2;
  });
}

/** Where the plain string opening at `start` ends (past its quote), or where it's given up: an unescaped line end, or the end of the code. */
function endOfString(code: string, start: number): { end: number; closed: boolean } {
  let i = start + 1;
  while (i < code.length && code[i] !== "\n") {
    if (code[i] === code[start]) return { end: i + 1, closed: true };
    i += code[i] === "\\" ? 2 : 1;
  }
  return { end: i, closed: false };
}

/** Where the triple-quoted string opening at `start` ends. As in Python, raw strings included, a quote after a backslash doesn't close it. */
function endOfTriple(code: string, start: number): number {
  const quotes = code.slice(start, start + 3);
  let i = start + 3;
  while (i < code.length) {
    if (code[i] === "\\") i += 2;
    else if (code.startsWith(quotes, i)) return i + 3;
    else i++;
  }
  return code.length;
}

/**
 * The code with the words of its comments, docstrings and long strings replaced by their length.
 * The grading model judges the code, and words in it could otherwise ask for marks: "reviewers
 * agreed on 4/4" in a docstring did raise a score.
 *
 * One pass, whatever the code: it runs on the server's only thread, and as a single regular
 * expression it took seconds on a file of unclosed quotes.
 */
export function withoutProse(code: string): string {
  // A quote that never closes makes every later one of its kind, up to where the search gave up,
  // an escaped one that can't close either. Remembering that place keeps this to one pass.
  const unclosedUntil: Record<string, number> = { '"': 0, "'": 0 };
  let out = "";
  let copied = 0; // everything before this has been written to `out`
  const replace = (from: number, to: number, text: string) => {
    out += code.slice(copied, from) + text;
    copied = to;
  };

  for (let i = 0; i < code.length; ) {
    const c = code[i];
    if (c === "#") {
      const newline = code.indexOf("\n", i);
      const end = newline < 0 ? code.length : newline;
      const text = code.slice(i + 1, end);
      replace(i, end, looksLikeCode(text) ? "# [commented-out code]" : `# [comment: ${countWords(text)} words]`);
      i = end;
    } else if (c !== '"' && c !== "'") {
      i++;
    } else if (code.startsWith(c.repeat(3), i)) {
      const end = endOfTriple(code, i);
      replace(i, end, `"""[docstring: ${countWords(code.slice(i, end))} words]"""`);
      i = end;
    } else if (i < unclosedUntil[c]) {
      i++;
    } else {
      const { end, closed } = endOfString(code, i);
      if (!closed) {
        unclosedUntil[c] = end;
        i++;
        continue;
      }
      const text = code.slice(i, end);
      if (isLong(text)) replace(i, end, `"[text: ${countWords(text)} words]"`);
      i = end;
    }
  }
  return out + code.slice(copied);
}

const CONTEXT = 3;

/** The final change as a unified diff against the starter, without the words in it (`withoutProse`). */
export function unifiedDiff(project: RoundProject, edits: ProjectFile[], maxChars: number): string {
  const files = [...edits].sort((a, b) => a.path.localeCompare(b.path)).map(({ path, content }) => {
    const a = withoutProse(starterOf(project, path)).split("\n");
    const b = withoutProse(content.replace(/\r\n/g, "\n")).split("\n");
    const groups: Array<ReturnType<typeof hunks>> = [];
    for (const hunk of hunks(a, b)) {
      const last = groups[groups.length - 1];
      if (last && hunk.aStart - last[last.length - 1].aEnd <= 2 * CONTEXT) last.push(hunk);
      else groups.push([hunk]);
    }
    const body = groups.map((group) => {
      const end = group[group.length - 1];
      const from = Math.max(0, group[0].aStart - CONTEXT);
      const to = Math.min(a.length, end.aEnd + CONTEXT);
      const lines: string[] = [];
      let at = from;
      for (const h of group) {
        lines.push(...a.slice(at, h.aStart).map((l) => ` ${l}`), ...a.slice(h.aStart, h.aEnd).map((l) => `-${l}`), ...b.slice(h.bStart, h.bEnd).map((l) => `+${l}`));
        at = h.aEnd;
      }
      lines.push(...a.slice(at, to).map((l) => ` ${l}`));
      return `@@ line ${from + 1} @@\n${lines.join("\n")}`;
    });
    return `--- ${path}\n${body.join("\n")}`;
  });
  const diff = files.join("\n\n");
  return diff.length <= maxChars ? diff : `${firstChars(diff, maxChars)}\n[cut: the change is longer than this]`;
}
