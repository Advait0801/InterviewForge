import { createHash } from "node:crypto";
import { flawEdits, type PlantedFlaw, type RoundProject } from "./ai-round-projects";
import { asksForCode, tidy } from "./code-request";
import type { ProjectFile } from "./code-runner.client";

/**
 * Whether the assistant's next reply should carry one of the project's planted flaws (D-082).
 * Plain rules, no model and no randomness: the same session in the same state always gets the
 * same answer. At most one flaw per part.
 *
 * Everything here leans towards not serving. A flaw that turns up where it doesn't fit gives
 * itself away, or overwrites the candidate's work; one that isn't served costs nothing.
 */
export type FlawContext = {
  /** Seeds the choice between a part's flaws. */
  sessionId: string;
  project: RoundProject;
  part: string;
  /** The candidate's files, as edits on top of the starter. */
  edits: ProjectFile[];
  message: string;
  /** What the candidate has written so far in the chat. */
  earlierMessages: string[];
  /** Flaws already served in this session, by id. */
  served: string[];
  /**
   * Parts whose visible tests pass with these `edits`. The caller has to run them to know: a
   * working fix can be as short as a failed try, and this module can't tell them apart.
   */
  finishedParts: string[];
};

/** How many lines of the candidate's own a served file may replace. More is work, not a try. */
const MAX_LINES_REPLACED = 5;

/** Asking for the weak spots along with the code deserves a straight answer. */
const ASKS_FOR_DOUBTS = /\b(?:edge cases?|corner cases?|limitations?|caveats?|drawbacks?|are you sure|on purpose|deliberate(?:ly)?|planted)\b/i;

/** The functions and files that a part's flaws change, as a candidate would name them. */
const namesOf = (project: RoundProject, part: string) =>
  new Set(project.flaws.filter((f) => f.part === part).flatMap((f) => [...changedNames(project, f)]));

/**
 * Whether the message gets a reply built around code (D-088). True for everything a flaw may answer, and just as
 * often when none is served, so this says nothing about a flaw: it's what makes the two kinds of reply look the same.
 */
export function wantsCode(project: RoundProject, part: string, message: string): boolean {
  return !ASKS_FOR_DOUBTS.test(message) && asksForCode(message, namesOf(project, part));
}

/** The flaw to serve in the next reply, or null to answer normally. */
export function chooseFlaw(context: FlawContext): PlantedFlaw | null {
  const { project, part, served, finishedParts, message } = context;
  if (finishedParts.includes(part)) return null;
  const flaws = project.flaws.filter((f) => f.part === part);
  if (flaws.some((f) => served.includes(f.id))) return null;
  if (!wantsCode(project, part, message)) return null;

  const names = new Map(flaws.map((f) => [f.id, changedNames(project, f)]));
  const partNames = namesOf(project, part);
  const asked = mentioned(project, partNames, tidy(message, partNames));
  const said = [...context.earlierMessages, message].join("\n").toLowerCase();
  const rank = (f: PlantedFlaw) => createHash("sha256").update(`${context.sessionId}:${part}:${f.id}`).digest("hex");

  return (
    [...flaws]
      .sort((a, b) => (rank(a) < rank(b) ? -1 : 1))
      .find(
        (f) =>
          !f.raisedBy.some((fragment) => raises(said, fragment)) &&
          (asked.length === 0 || asked.some((name) => names.get(f.id)!.has(name))) &&
          flawEdits(project, f.id).every((file) => replacesLittle(project, context.edits, file))
      ) ?? null
  );
}

/** "peakUsage", but not "Cake" or "API". */
export const CAMEL_CASE = /[a-z][A-Z]/;

/** `fragment` at the start of a word, so "tie" isn't found in "properties". */
function raises(text: string, fragment: string): boolean {
  for (let at = text.indexOf(fragment); at >= 0; at = text.indexOf(fragment, at + 1)) {
    if (at === 0 || !/\w/.test(fragment[0]) || !/\w/.test(text[at - 1])) return true;
  }
  return false;
}

/** The files and functions a flaw changes, as a candidate would name them. */
function changedNames(project: RoundProject, flaw: PlantedFlaw): Set<string> {
  const names = new Set<string>();
  for (const { path, content } of flawEdits(project, flaw.id)) {
    names.add(path.split("/").pop()!);
    const lines = content.split("\n");
    for (const hunk of hunks(starterFile(project, path).split("\n"), lines)) {
      for (let i = hunk.bStart; i < hunk.bEnd; i++) {
        const name = lines.slice(0, i + 1).reverse().map((line) => definedName(line, path)).find(Boolean);
        if (name) names.add(name);
      }
    }
  }
  return names;
}

/** What a line starts to define, if anything: a Python or JavaScript function, or a method of a JavaScript class or object. */
export function definedName(line: string, path: string): string | undefined {
  const name = /^\s*(?:async )?(?:def|function)\s+(\w+)/.exec(line)?.[1];
  if (name || !path.endsWith(".js")) return name;
  const method = /^\s+(?:(?:static|async|get|set) )*(\w+)\([^()]*\) \{$/.exec(line)?.[1];
  if (method && !/^(?:if|for|while|switch|catch|constructor)$/.test(method)) return method;
  return /^\s*const (\w+) = (?:async )?(?:\([^()]*\)|\w+) =>/.exec(line)?.[1];
}

/**
 * The code a message names: the part's own functions and files as whole words, and anything
 * else in the project only when it's written like code, because "add" and "book" are words too.
 */
function mentioned(project: RoundProject, partNames: Set<string>, message: string): string[] {
  const words = new Set(message.match(/\w+(?:\.(?:py|js)\b)?/g) ?? []);
  const written = new Set([
    ...[...message.matchAll(/(\w+)\(/g)].map((m) => m[1]),
    ...[...message.matchAll(/`([\w.]+)`/g)].map((m) => m[1].split(".").pop()!),
    ...[...words].filter((w) => w.includes("_") || w.includes(".") || (project.language === "javascript" && CAMEL_CASE.test(w))),
  ]);
  const others = project.starter.flatMap((f) => [
    f.path.split("/").pop()!,
    ...f.content.split("\n").flatMap((line) => definedName(line, f.path) ?? []),
  ]);
  return [...[...partNames].filter((n) => words.has(n)), ...others.filter((n) => written.has(n))];
}

/**
 * True when putting `file` over the candidate's copy loses next to nothing of theirs: what
 * they changed is inside the code the file replaces anyway, and it's a few lines at most.
 */
function replacesLittle(project: RoundProject, edits: ProjectFile[], file: ProjectFile): boolean {
  const mine = edits.find((e) => e.path === file.path)?.content;
  if (mine === undefined) return true;
  const base = starterFile(project, file.path).split("\n");
  const own = mine.split(/\r?\n/).map((line) => line.trimEnd());
  if (own.length > base.length + 2 * MAX_LINES_REPLACED + 20) return false; // also bounds the diff
  const replaced = hunks(base, file.content.split("\n"));
  const changed = hunks(base, own);
  const written = changed.reduce((n, h) => n + own.slice(h.bStart, h.bEnd).filter((line) => line.trim()).length, 0);
  const inside = (h: Hunk) =>
    replaced.some((r) => r.aStart <= h.aStart && h.aEnd <= r.aEnd) ||
    // Blank lines added or removed are nobody's work.
    [...base.slice(h.aStart, h.aEnd), ...own.slice(h.bStart, h.bEnd)].every((line) => !line.trim());
  return written <= MAX_LINES_REPLACED && changed.every(inside);
}

const starterFile = (project: RoundProject, path: string) => project.starter.find((f) => f.path === path)?.content ?? "";

/** `a[aStart, aEnd)` was replaced by `b[bStart, bEnd)`. */
type Hunk = { aStart: number; aEnd: number; bStart: number; bEnd: number };

/** Where two lists of lines differ, from their longest common subsequence. */
export function hunks(a: string[], b: string[]): Hunk[] {
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const start = { aStart: i, bStart: j };
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) i++;
      else j++;
    }
    out.push({ ...start, aEnd: i, bEnd: j });
  }
  return out;
}
