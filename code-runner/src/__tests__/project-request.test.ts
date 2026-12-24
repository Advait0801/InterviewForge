import { describe, expect, it } from "vitest";
import {
  MAX_PROJECT_BYTES,
  MAX_PROJECT_FILES,
  parseProjectReport,
  projectFilesInOrder,
  validateProjectRequest,
  type ProjectRunRequest,
} from "../project-request";

const request = (changes: Partial<ProjectRunRequest> = {}): ProjectRunRequest => ({
  language: "python3",
  baseFiles: [{ path: "pkg/a.py", content: "base" }, { path: "README.md", content: "" }],
  edits: [{ path: "pkg/a.py", content: "edit" }],
  editable: ["pkg/a.py"],
  testFiles: [{ path: "tests/test_a.py", content: "test" }],
  tests: ["tests.test_a.T.test_x", "tests.test_a.T.test_y"],
  detail: true,
  ...changes,
});

describe("what a project run accepts", () => {
  it("an edit to an editable file", () => {
    expect(validateProjectRequest(request())).toBeNull();
  });

  it.each([
    "../a.py", "pkg/../../a.py", "/etc/passwd", "pkg//a.py", "./pkg/a.py", "pkg/.hidden.py", "pkg\\..\\a.py",
    "pkg/a.py\0", "pkg/a.py\n", "pkg/", "", "a".repeat(81),
  ])("not the path %j, wherever it appears", (path) => {
    const file = [{ path, content: "" }];
    // Also when the allowlist names it: a mistake in a manifest can't open the filesystem.
    expect(validateProjectRequest(request({ edits: file, editable: [path] }))).toMatch(/Invalid path/);
    expect(validateProjectRequest(request({ baseFiles: file }))).toMatch(/Invalid path/);
    expect(validateProjectRequest(request({ testFiles: file }))).toMatch(/Invalid path/);
  });

  it.each(["README.md", "pkg/new.py", "unittest.py", "PKG/a.py"])("not an edit to %s, which isn't editable", (path) => {
    expect(validateProjectRequest(request({ edits: [{ path, content: "" }] }))).toMatch(/not an editable file/);
  });

  it("not an edit to a test file, even one the allowlist names", () => {
    const path = "tests/test_a.py";
    expect(validateProjectRequest(request({ edits: [{ path, content: "" }], editable: [path] }))).toMatch(/is a test file/);
  });

  it("not a duplicate path, an odd test id, or a request that's too big", () => {
    const twice = [{ path: "pkg/a.py", content: "1" }, { path: "pkg/a.py", content: "2" }];
    expect(validateProjectRequest(request({ edits: twice }))).toMatch(/same path twice/);
    for (const id of ["os.system", "tests.test_a.T.x()", "tests/test_a", ""]) {
      expect(validateProjectRequest(request({ tests: [id] })), id).toMatch(/Invalid test id/);
    }
    expect(validateProjectRequest(request({ tests: [] }))).toMatch(/1 to/);
    expect(validateProjectRequest(request({ edits: [{ path: "pkg/a.py", content: "é".repeat(MAX_PROJECT_BYTES / 2 + 1) }] }))).toMatch(/bytes/);
    const many = Array.from({ length: MAX_PROJECT_FILES + 1 }, (_, i) => ({ path: `f${i}.py`, content: "" }));
    expect(validateProjectRequest(request({ baseFiles: many }))).toMatch(/files/);
  });

  it("a JavaScript project, with its own kind of test id", () => {
    const js = (tests: string[]) => request({ language: "javascript", tests });
    expect(validateProjectRequest(js(["tests/cache.test.js > cache > an entry's life ends, once", "tests/a.test.js > x"]))).toBeNull();
    for (const id of ["tests.test_a.T.test_x", "tests/cache.js > a > b", "../a.test.js > a > b", "tests/../../a.test.js > a", "tests/a.test.js", "tests/a.test.js > a\nb", "tests/a.test.js > ${x}", " > a"]) {
      expect(validateProjectRequest(js([id])), id).toMatch(/Invalid test id/);
    }
    expect(validateProjectRequest(request({ tests: ["tests/a.test.js > a > b"] }))).toMatch(/Invalid test id/);
  });

  it.each([null, undefined, [], "x", {}, { ...request(), edits: [{ path: 1 }] }, { ...request(), detail: "false" }, { ...request(), language: "ruby" }])(
    "not a malformed body (%#)",
    (body) => {
      expect(validateProjectRequest(body)).toEqual(expect.any(String));
    }
  );

  it("writes the candidate's files over ours, and the tests last", () => {
    expect(projectFilesInOrder(request()).map((f) => f.content)).toEqual(["base", "", "edit", "test"]);
  });
});

describe("reading the harness's report", () => {
  const [x, y] = request().tests;
  const line = (o: object) => `${JSON.stringify(o)}\n`;

  it("keeps the order asked for, ignoring noise, unknown names and repeats", () => {
    const out = `noise\n${line({ name: y, passed: true })}{"cut\n${line({ name: "made.up.T.test_z", passed: true })}${line({ name: x, passed: false, error: "E" })}${line({ name: x, passed: true })}`;
    expect(parseProjectReport(out, request(), false)).toEqual({
      passed: false,
      stopped: "done",
      tests: [{ name: x, passed: false, error: "E" }, { name: y, passed: true }],
    });
  });

  it("only `true` is a pass", () => {
    const out = line({ name: x, passed: "true" }) + line({ name: y, passed: 1 });
    expect(parseProjectReport(out, request(), false).tests.map((t) => t.passed)).toEqual([false, false]);
  });

  it("a test with no result failed, and says why the run ended", () => {
    const out = line({ name: x, passed: true });
    expect(parseProjectReport(out, request(), true)).toMatchObject({ passed: false, stopped: "time_limit", tests: [{ passed: true }, { passed: false, error: expect.stringMatching(/time limit/) }] });
    expect(parseProjectReport("", request(), false)).toMatchObject({ passed: false, stopped: "crashed" });
  });

  it("without detail, a result is a name and pass/fail even if the harness sent more", () => {
    const out = line({ name: x, passed: false, error: "SECRET", output: "SECRET", extra: "SECRET" });
    expect(parseProjectReport(out, request({ detail: false }), true)).toEqual({
      passed: false,
      stopped: "time_limit",
      tests: [{ name: x, passed: false }, { name: y, passed: false }],
    });
  });
});
