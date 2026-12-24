/**
 * What a project run may contain. A project is several files: ours (`baseFiles`), the
 * candidate's changes to some of them (`edits`) and the tests. Only `edits` is untrusted, and
 * it may only replace files the project lists in `editable`.
 */
export type ProjectFile = { path: string; content: string };

/** Each has a harness in harnesses/ and a kind of test id. */
export const PROJECT_LANGUAGES = ["python3", "javascript"] as const;
export type ProjectLanguage = (typeof PROJECT_LANGUAGES)[number];

export interface ProjectRunRequest {
  language: ProjectLanguage;
  /** The project as we wrote it. */
  baseFiles: ProjectFile[];
  /** The candidate's versions of files in `editable`. */
  edits: ProjectFile[];
  /** The project's allowlist: the only paths an edit may use. */
  editable: string[];
  testFiles: ProjectFile[];
  /**
   * In the order to run them; the result has exactly these. Python: dotted unittest ids.
   * JavaScript: "tests/cache.test.js > group > name".
   */
  tests: string[];
  /**
   * True returns each test's traceback and output. False (hidden tests) returns only a name
   * and pass/fail: the project's code can read any test file in its container, so nothing it
   * prints or raises may come back from a run that holds hidden tests.
   */
  detail: boolean;
}

export type ProjectTestResult = { name: string; passed: boolean; error?: string; output?: string };

export interface ProjectRunResult {
  passed: boolean;
  /** `crashed`: the process died before reporting every test (killed, or it exited early). */
  stopped: "done" | "time_limit" | "crashed";
  tests: ProjectTestResult[];
}

export const MAX_PROJECT_FILES = 60;
export const MAX_PROJECT_BYTES = 1024 * 1024;
export const MAX_PROJECT_TESTS = 200;

/** Relative, forward slashes, no part starting with a dot: so no "..", no absolute path. */
const SAFE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;
/** The tar header's name field, less the archive's own prefix. */
const MAX_PATH_CHARS = 80;
const TEST_ID: Record<ProjectLanguage, RegExp> = {
  python3: /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){2,}$/,
  javascript: /^[A-Za-z0-9_][A-Za-z0-9_/.-]{0,80}\.test\.js(?: > [A-Za-z0-9][A-Za-z0-9 ,'-]{0,120}){1,3}$/,
};

export function isSafePath(path: unknown): path is string {
  return typeof path === "string" && path.length <= MAX_PATH_CHARS && SAFE_PATH.test(path);
}

const isFileList = (v: unknown): v is ProjectFile[] =>
  Array.isArray(v) && v.every((f) => f && typeof f.path === "string" && typeof f.content === "string");
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** Why a request can't be run, or null. Everything is checked before a container exists. */
export function validateProjectRequest(body: unknown): string | null {
  const r = (body ?? {}) as Partial<Record<keyof ProjectRunRequest, unknown>>;
  const language = PROJECT_LANGUAGES.find((l) => l === r.language);
  if (!language) return `language must be ${PROJECT_LANGUAGES.join(" or ")}`;
  if (!isFileList(r.baseFiles) || !isFileList(r.edits) || !isFileList(r.testFiles)) {
    return "baseFiles, edits and testFiles must be arrays of { path, content }";
  }
  if (!isStringList(r.editable) || !isStringList(r.tests)) return "editable and tests must be arrays of strings";
  if (typeof r.detail !== "boolean") return "detail must be true or false";
  if (r.tests.length === 0 || r.tests.length > MAX_PROJECT_TESTS) return `tests must have 1 to ${MAX_PROJECT_TESTS} entries`;
  if (new Set(r.tests).size !== r.tests.length) return "tests has duplicates";
  const badTest = r.tests.find((t) => !TEST_ID[language].test(t) || (language === "javascript" && !isSafePath(t.split(" > ")[0])));
  if (badTest !== undefined) return `Invalid test id ${JSON.stringify(badTest)}`;

  const all = [...r.baseFiles, ...r.edits, ...r.testFiles];
  if (all.length > MAX_PROJECT_FILES) return `A project run is limited to ${MAX_PROJECT_FILES} files`;
  if (all.reduce((n, f) => n + Buffer.byteLength(f.content), 0) > MAX_PROJECT_BYTES) {
    return `A project run is limited to ${MAX_PROJECT_BYTES} bytes`;
  }
  const badPath = [...all.map((f) => f.path), ...r.editable].find((p) => !isSafePath(p));
  if (badPath !== undefined) return `Invalid path ${JSON.stringify(badPath)}`;
  for (const [label, files] of [["baseFiles", r.baseFiles], ["edits", r.edits], ["testFiles", r.testFiles]] as const) {
    if (new Set(files.map((f) => f.path)).size !== files.length) return `${label} has the same path twice`;
  }

  const editable = new Set(r.editable);
  const testPaths = new Set(r.testFiles.map((f) => f.path));
  for (const { path } of r.edits) {
    if (testPaths.has(path)) return `${JSON.stringify(path)} is a test file`;
    if (!editable.has(path)) return `${JSON.stringify(path)} is not an editable file of this project`;
  }
  return null;
}

/** Archive order: ours, then the candidate's, then the tests, so a later write always wins. */
export function projectFilesInOrder(r: ProjectRunRequest): ProjectFile[] {
  return [...r.baseFiles, ...r.edits, ...r.testFiles];
}

/**
 * The harness's lines against the tests that were asked for. The request decides which names
 * come back, never the output, and without `detail` a test is reduced to name and pass/fail
 * here as well as in the harness.
 */
export function parseProjectReport(
  output: string,
  request: Pick<ProjectRunRequest, "tests" | "detail">,
  timedOut: boolean
): ProjectRunResult {
  const reported = new Map<string, ProjectTestResult>();
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    let parsed: Partial<ProjectTestResult>;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // cut off by a kill
    }
    if (typeof parsed.name === "string" && !reported.has(parsed.name)) reported.set(parsed.name, parsed as ProjectTestResult);
  }

  const tests = request.tests.map((name): ProjectTestResult => {
    const r = reported.get(name);
    const passed = r?.passed === true;
    if (!request.detail) return { name, passed };
    if (!r) return { name, passed, error: timedOut ? "Not finished: the run reached its time limit" : "Not finished: the run stopped early" };
    return {
      name,
      passed,
      ...(typeof r.error === "string" ? { error: r.error } : {}),
      ...(typeof r.output === "string" ? { output: r.output } : {}),
    };
  });
  const complete = request.tests.every((name) => reported.has(name));
  return {
    passed: tests.every((t) => t.passed),
    stopped: complete ? "done" : timedOut ? "time_limit" : "crashed",
    tests,
  };
}
