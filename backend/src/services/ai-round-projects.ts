import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ProjectFile, ProjectLanguage, ProjectRunRequest } from "./code-runner.client";
import { badRequest } from "./errors";
import { MAX_CODE_CHARS, MAX_PROJECT_EDIT_BYTES } from "./limits";

/**
 * The projects of the AI-assisted coding round, stored as data (D-081):
 *
 *   ai_round_projects/<slug>/
 *     project.json      parts, editable files, every test, every planted flaw
 *     starter/          what the candidate gets
 *     tests/            visible tests
 *     hidden_tests/     never leave the server
 *     reference/<part>/ the files that part's solution changes, on top of the parts before it
 *     flaws/<id>/       a plausible wrong version: the files it changes, on top of its part's
 *                       reference. It passes the visible tests and fails its `detector`.
 *     play.json         what the scripted candidates say; for scripts only, never loaded here
 *
 * scripts/verify_ai_round_projects.ts checks all of it in the real sandbox. How to add a project:
 * docs/ai-round-projects.md.
 */
export const PROJECTS_DIR = join(__dirname, "..", "..", "ai_round_projects");

export type ProjectTest = { id: string; part: string; failsAtStart?: boolean };
export type PlantedFlaw = {
  id: string;
  part: string;
  summary: string;
  /** Where the project says what the flaw gets wrong: `text`, word for word, in a file the candidate has. */
  rule: { file: string; text: string };
  detector: string;
  /**
   * Lower-case starts of words that mean the candidate is already thinking about the case this flaw
   * gets wrong ("cancel", "back-to-back"). The flaw isn't served once they have raised it.
   */
  raisedBy: string[];
};

type Manifest = {
  slug: string;
  title: string;
  language: ProjectLanguage;
  editable: string[];
  parts: Array<{ id: string; title: string; brief: string }>;
  tests: ProjectTest[];
  flaws: PlantedFlaw[];
};

export type RoundProject = Manifest & {
  starter: ProjectFile[];
  visibleTestFiles: ProjectFile[];
  hiddenTestFiles: ProjectFile[];
};

export type Suite = "visible" | "hidden";

const HIDDEN_DIR = "hidden_tests";
/** Python ids are dotted; a JavaScript id starts with the file: "hidden_tests/x.test.js > group > name". */
const HIDDEN_ID = new RegExp(`^${HIDDEN_DIR}[./]`);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const cache = new Map<string, RoundProject>();

export const isHiddenTest = (test: Pick<ProjectTest, "id">) => HIDDEN_ID.test(test.id);

/** Every source file under `dir`, as paths relative to it, optionally under a prefix. */
function readTree(dir: string, prefix = ""): ProjectFile[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) return entry.name === "__pycache__" ? [] : readTree(join(dir, entry.name), `${path}/`);
      return /\.(py|js|md)$/.test(entry.name) ? [{ path, content: readFileSync(join(dir, entry.name), "utf8") }] : [];
    });
}

export function listProjects(): string[] {
  return readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && SLUG.test(e.name))
    .map((e) => e.name)
    .sort();
}

export function loadProject(slug: string): RoundProject | null {
  if (!SLUG.test(slug)) return null;
  const cached = cache.get(slug);
  if (cached) return cached;
  const dir = join(PROJECTS_DIR, slug);
  if (!existsSync(join(dir, "project.json"))) return null;
  const project: RoundProject = {
    ...(JSON.parse(readFileSync(join(dir, "project.json"), "utf8")) as Manifest),
    starter: readTree(join(dir, "starter")),
    visibleTestFiles: readTree(join(dir, "tests"), "tests/"),
    hiddenTestFiles: readTree(join(dir, HIDDEN_DIR), `${HIDDEN_DIR}/`),
  };
  cache.set(slug, project);
  return project;
}

/** The files a candidate would have after solving the parts up to and including `part`. */
export function referenceEdits(project: RoundProject, part: string): ProjectFile[] {
  const index = project.parts.findIndex((p) => p.id === part);
  if (index < 0) throw new Error(`Unknown part ${part}`);
  return overlay(...project.parts.slice(0, index + 1).map((p) => readTree(join(PROJECTS_DIR, project.slug, "reference", p.id))));
}

/** The files a planted flaw changes. */
export function flawEdits(project: RoundProject, flawId: string): ProjectFile[] {
  if (!project.flaws.some((f) => f.id === flawId)) throw new Error(`Unknown flaw ${flawId}`);
  return readTree(join(PROJECTS_DIR, project.slug, "flaws", flawId));
}

/** Later layers win, file by file. */
export function overlay(...layers: ProjectFile[][]): ProjectFile[] {
  return [...new Map(layers.flat().map((f) => [f.path, f])).values()];
}

/** The candidate's edits may only replace editable files, each once, within the size limits. Throws a 400. */
export function checkEdits(project: RoundProject, edits: ProjectFile[]): void {
  const editable = new Set(project.editable);
  if (new Set(edits.map((e) => e.path)).size !== edits.length) throw badRequest("The same file is listed twice");
  if (edits.reduce((n, e) => n + Buffer.byteLength(e.content), 0) > MAX_PROJECT_EDIT_BYTES) {
    throw badRequest(`The changed files are larger than ${MAX_PROJECT_EDIT_BYTES} bytes together`);
  }
  for (const { path, content } of edits) {
    if (!editable.has(path)) throw badRequest(`${JSON.stringify(path)} is not an editable file of this project`);
    if (content.length > MAX_CODE_CHARS) throw badRequest(`${path} is longer than ${MAX_CODE_CHARS} characters`);
  }
}

/**
 * What to send to the runner for one suite. `edits` are the candidate's files.
 *
 * A visible run doesn't contain the hidden tests at all: the project's code runs beside the
 * test files and could read them, and a visible run returns its output. A hidden run returns
 * names and pass/fail only.
 *
 * `parts` limits the run to those parts' tests; `only` to the tests it lists.
 */
export function buildProjectRun(
  project: RoundProject,
  edits: ProjectFile[],
  suite: Suite,
  { parts, only }: { parts?: string[]; only?: string[] } = {}
): ProjectRunRequest {
  checkEdits(project, edits);
  const hidden = suite === "hidden";
  return {
    language: project.language,
    baseFiles: project.starter,
    edits: edits.map(({ path, content }) => ({ path, content })),
    editable: project.editable,
    testFiles: hidden ? project.hiddenTestFiles : project.visibleTestFiles,
    tests: project.tests
      .filter((t) => isHiddenTest(t) === hidden && (!parts || parts.includes(t.part)) && (!only || only.includes(t.id)))
      .map((t) => t.id),
    detail: !hidden,
  };
}
