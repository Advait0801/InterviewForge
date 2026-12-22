import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectArchive, projectSandboxConfig } from "../project-runner";
import type { ProjectRunRequest } from "../project-request";
import { sandboxConfigFor } from "../runner";

/**
 * The Python harness, run directly with the machine's python3 on our own small test files.
 * No sandbox here; scripts/verify_multi_file_runner.ts covers hostile code in the real one.
 */
const HARNESS = join(__dirname, "..", "harnesses", "python_project.py");
let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function harness(files: Record<string, string>, tests: string[], options: { detail?: boolean; testTimeoutS?: number } = {}) {
  dir = mkdtempSync(join(tmpdir(), "project-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const config = join(dir, "run.json");
  writeFileSync(config, JSON.stringify({ root: dir, tests, detail: options.detail ?? true, testTimeoutS: options.testTimeoutS ?? 5 }));
  const stdout = execFileSync("python3", ["-I", "-B", HARNESS, config], { timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { name: string; passed: boolean; error?: string; output?: string });
}

const suite = (body: string) => ({ "tests/__init__.py": "", "tests/test_a.py": `import unittest, sys, os, time, threading\nclass T(unittest.TestCase):\n${body}` });
const id = (name: string) => `tests.test_a.T.${name}`;

describe("the Python project harness", () => {
  it("reports each test on its own, with its own output", () => {
    const [ok, bad] = harness(
      suite("    def test_ok(self):\n        print('from ok')\n    def test_bad(self):\n        print('from bad')\n        self.assertEqual(1, 2)\n"),
      [id("test_ok"), id("test_bad")]
    );
    expect(ok).toEqual({ name: id("test_ok"), passed: true, output: "from ok\n" });
    expect(bad).toMatchObject({ passed: false, output: "from bad\n", error: expect.stringContaining("AssertionError: 1 != 2") });
  });

  it("without detail, sends neither the error nor the output", () => {
    const results = harness(suite("    def test_bad(self):\n        print('SECRET')\n        self.fail('SECRET')\n"), [id("test_bad")], { detail: false });
    expect(results).toEqual([{ name: id("test_bad"), passed: false }]);
  });

  it("counts only a plain pass: not a skip, an expected failure, a failed subtest or a missing test", () => {
    const names = ["test_skip", "test_expected", "test_sub", "test_missing"].map(id);
    const results = harness(
      suite(
        "    @unittest.skip('no')\n    def test_skip(self): pass\n    @unittest.expectedFailure\n    def test_expected(self): self.fail()\n" +
          "    def test_sub(self):\n        for i in range(2):\n            with self.subTest(i=i): self.assertEqual(i, 0)\n"
      ),
      names
    );
    expect(results.map((r) => [r.name, r.passed])).toEqual(names.map((n) => [n, false]));
  });

  it("a looping test and an exiting one fail alone", () => {
    const names = ["test_a_loop", "test_b_exit", "test_c_ok"].map(id);
    const results = harness(
      suite("    def test_a_loop(self):\n        try:\n            while True: pass\n        except Exception: pass\n    def test_b_exit(self): sys.exit(0)\n    def test_c_ok(self): pass\n"),
      names,
      { testTimeoutS: 0.3 }
    );
    expect(results.map((r) => r.passed)).toEqual([false, false, true]);
    expect(results[0].error).toContain("Timed out after 0.3 s");
  });

  it("a syntax error fails the tests that need the file", () => {
    const files = { ...suite("    def test_x(self):\n        import broken\n    def test_y(self): pass\n"), "broken.py": "def (:\n" };
    const [x, y] = harness(files, [id("test_x"), id("test_y")]);
    expect(x).toMatchObject({ passed: false, error: expect.stringContaining("SyntaxError") });
    expect(y.passed).toBe(true);
  });

  it("a forked child that returns doesn't report, and a running thread doesn't hold the run open", () => {
    const started = Date.now();
    const results = harness(
      suite("    def test_fork(self): os.fork()\n    def test_thread(self): threading.Thread(target=time.sleep, args=(15,)).start()\n"),
      [id("test_fork"), id("test_thread")]
    );
    expect(results.map((r) => r.name)).toEqual([id("test_fork"), id("test_thread")]);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("the project sandbox", () => {
  const { Image, Cmd, ...rest } = projectSandboxConfig();
  const request: ProjectRunRequest = {
    language: "python3",
    baseFiles: [{ path: "pkg/a.py", content: "base" }],
    edits: [{ path: "pkg/a.py", content: "edit" }],
    editable: ["pkg/a.py"],
    testFiles: [{ path: "tests/test_a.py", content: "test" }],
    tests: [id("test_x")],
    detail: false,
  };

  it("is the one every run gets, apart from the command", () => {
    const { Image: image, Cmd: _cmd, ...reference } = sandboxConfigFor("python3");
    expect(rest).toEqual(reference);
    expect(Image).toBe(image);
  });

  it("keeps the project out of the directory the sandbox user owns", () => {
    // In /home/runner, running code could move the project aside and swap in its own tests.
    expect(Cmd.join(" ")).toContain("/opt/harness/");
    expect(Cmd.join(" ")).not.toContain("/home/runner");
  });

  it("lists every directory first, then the candidate's files before the tests", () => {
    const names = projectArchive(request).map((f) => f.name);
    expect(names).toEqual([
      "harness/", "project/", "project/pkg/", "project/tests/",
      "project/pkg/a.py", "project/pkg/a.py", "project/tests/test_a.py",
      "harness/python_project.py", "harness/run.json",
    ]);
  });
});
