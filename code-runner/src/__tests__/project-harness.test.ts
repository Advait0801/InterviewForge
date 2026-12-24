import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectArchive, projectSandboxConfig } from "../project-runner";
import { PROJECT_LANGUAGES, type ProjectRunRequest } from "../project-request";
import { sandboxConfigFor } from "../runner";

/**
 * The Python and JavaScript harnesses, run directly with the machine's python3 and node on our own small
 * test files. No sandbox here; scripts/verify_multi_file_runner.ts covers hostile code in the real one.
 */
const HARNESSES = join(__dirname, "..", "harnesses");
const COMMANDS = {
  python3: ["python3", "-I", "-B", join(HARNESSES, "python_project.py")],
  javascript: [process.execPath, join(HARNESSES, "javascript_project.js")],
};
let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Options = { detail?: boolean; testTimeoutS?: number; language?: keyof typeof COMMANDS };
function harness(files: Record<string, string>, tests: string[], options: Options = {}) {
  dir = mkdtempSync(join(tmpdir(), "project-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const config = join(dir, "run.json");
  writeFileSync(config, JSON.stringify({ root: dir, tests, detail: options.detail ?? true, testTimeoutS: options.testTimeoutS ?? 5 }));
  const [command, ...args] = COMMANDS[options.language ?? "python3"];
  const stdout = execFileSync(command, [...args, config], { timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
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

describe("the JavaScript project harness", () => {
  const js = (body: string, extra: Record<string, string> = {}) => ({
    "tests/a.test.js": `const { describe, test, it, beforeEach, afterEach } = require("node:test");\nconst assert = require("node:assert/strict");\ndescribe("T", () => {\n${body}\n});\n`,
    ...extra,
  });
  const jid = (name: string, file = "a") => `tests/${file}.test.js > T > ${name}`;
  const run = (files: Record<string, string>, names: string[], options: Options = {}) => harness(files, names, { language: "javascript", ...options });

  it("reports each test on its own, with its own output", () => {
    const [ok, bad] = run(js(`test("ok", () => console.log("from ok"));\ntest("bad", () => { console.error("from bad"); assert.equal(1, 2); });`), [jid("ok"), jid("bad")]);
    expect(ok).toEqual({ name: jid("ok"), passed: true, output: "from ok\n" });
    expect(bad).toMatchObject({ passed: false, output: "from bad\n", error: expect.stringContaining("1 !== 2") });
    expect(bad.error).not.toMatch(/node:internal|javascript_project/);
  });

  it("without detail, sends neither the error nor the output", () => {
    const results = run(js(`test("bad", () => { console.log("SECRET"); throw new Error("SECRET"); });`), [jid("bad")], { detail: false });
    expect(results).toEqual([{ name: jid("bad"), passed: false }]);
  });

  it("runs hooks around each test, outer ones first, and waits for promises", () => {
    const body = `
      const log = [];
      beforeEach(() => { log.length = 0; log.push("outer"); });
      describe("inner", () => {
        beforeEach(async () => { await null; log.push("inner"); });
        afterEach(() => console.log(log.join(" ")));
        test("x", async () => { await new Promise((r) => setTimeout(r, 5)); log.push("x"); assert.deepEqual(log, ["outer", "inner", "x"]); });
      });`;
    expect(run(js(body), ["tests/a.test.js > T > inner > x"])).toEqual([{ name: "tests/a.test.js > T > inner > x", passed: true, output: "outer inner x\n" }]);
  });

  it("fails what never ran: a missing test, a missing file, options, a second test of the same name", () => {
    const cases: Array<[Record<string, string>, string, RegExp]> = [
      [js(`test("x", () => {});`), jid("nope"), /no such test/],
      [js(""), jid("x", "b"), /Cannot find module/],
      [js(`test("x", { skip: true }, () => {});`), jid("x"), /Not supported/],
      [js(`test("x", () => {}); test("x", () => {});`), jid("x"), /two tests called/],
      [js(`test("x", () => { test("inside", () => {}); });`), jid("x"), /inside another test/],
      [js(`test.skip("x", () => {});`), jid("x"), /not a function/],
    ];
    for (const [files, name, error] of cases) expect(run(files, [name])).toEqual([expect.objectContaining({ passed: false, error: expect.stringMatching(error) })]);
  });

  it("a test that loops, exits, never settles or throws later fails alone", () => {
    const names = ["loops", "exits", "waits", "never", "throws later", "rejects", "fine"].map((n) => jid(n));
    const results = run(
      js(`
        test("loops", () => { console.log("before"); try { for (;;); } catch {} });
        test("exits", () => process.exit(0));
        test("waits", async () => { setInterval(() => {}, 50); await new Promise(() => {}); });
        test("never", () => new Promise(() => {}));
        test("throws later", async () => { setTimeout(() => { throw new Error("late"); }, 5); await new Promise((r) => setTimeout(r, 200)); });
        test("rejects", async () => { Promise.reject(new Error("unhandled")); await new Promise((r) => setTimeout(r, 200)); });
        test("fine", () => {});`),
      names,
      { testTimeoutS: 0.6 }
    );
    expect(results.map((r) => [r.name, r.passed])).toEqual(names.map((n) => [n, n === jid("fine")]));
    expect(results[0]).toMatchObject({ error: "Timed out after 0.6 s", output: "before\n" });
    expect(results[1].error).toMatch(/ended before the test did \(exit code 0\)/);
    expect(results[4].error).toMatch(/late/);
    expect(results[5].error).toMatch(/unhandled/);
  });

  it("a loop at the top of a file fails only the tests that load the file", () => {
    const files = { ...js(`test("needs it", () => require("../lib/loop"));\ntest("doesn't", () => {});`), "lib/loop.js": "for (;;);\n" };
    const names = [jid("needs it"), jid("doesn't")];
    expect(run(files, names, { testTimeoutS: 0.6 }).map((r) => r.passed)).toEqual([false, true]);
    const top = { "tests/a.test.js": "for (;;);", ...Object.fromEntries(Object.entries(js(`test("x", () => {});`)).map(([, c]) => ["tests/b.test.js", c])) };
    expect(run(top, [jid("x"), jid("x", "b")], { testTimeoutS: 0.6 }).map((r) => r.passed)).toEqual([false, true]);
  });

  it("a syntax error fails the tests that need the file, each time, and says where", () => {
    const files = { ...js(`test("x", () => require("../lib/broken"));\ntest("y", () => require("../lib/broken"));\ntest("z", () => {});`), "lib/broken.js": "const a = ;\n" };
    const [x, y, z] = run(files, [jid("x"), jid("y"), jid("z")]);
    for (const r of [x, y]) expect(r).toMatchObject({ passed: false, error: expect.stringMatching(/broken\.js:1[^]*SyntaxError/) });
    expect(z.passed).toBe(true);
  });

  it("garbage on the harness's own pipe isn't a result, and doesn't stop the next test", () => {
    const flood = `test("flood", () => { const fs = require("node:fs"); for (;;) fs.writeSync(3, "x".repeat(65536)); });`;
    const forged = `test("forged", () => { require("node:fs").writeSync(3, '{"index":2,"passed":true}\\n{"index":"1"}\\nnull\\n'); throw new Error("no"); });`;
    const results = run(js(`${flood}\n${forged}\ntest("last", () => { throw new Error("no"); });`), ["flood", "forged", "last"].map((n) => jid(n)), { testTimeoutS: 2 });
    expect(results.map((r) => r.passed)).toEqual([false, false, false]);
    expect(JSON.stringify(results).length).toBeLessThan(20_000);
  });

  it("a result isn't lost when the project wrote to that pipe without ending its line", () => {
    const body = `test("x", () => { console.log("seen"); require("node:fs").writeSync(3, "junk"); });\ntest("y", () => {});`;
    expect(run(js(body), [jid("x"), jid("y")])).toEqual([{ name: jid("x"), passed: true, output: "seen\n" }, { name: jid("y"), passed: true }]);
  });

  it("our test files mean the same to node's own runner", () => {
    const files = js(`beforeEach(() => {});\ntest("x", () => {});\nit("y", async () => {});`);
    expect(run(files, [jid("x"), jid("y")]).every((r) => r.passed)).toBe(true);
    dir = mkdtempSync(join(tmpdir(), "project-"));
    writeFileSync(join(dir, "a.test.js"), files["tests/a.test.js"]);
    expect(execFileSync(process.execPath, ["--test", dir + "/a.test.js"], { env: { PATH: process.env.PATH } }).toString()).toMatch(/pass 2/);
  });
});

describe.each(PROJECT_LANGUAGES)("the project sandbox for %s", (language) => {
  const { Image, Cmd, ...rest } = projectSandboxConfig(language);
  const [name, test, harnessFile] = { python3: ["a.py", id("test_x"), "python_project.py"], javascript: ["a.test.js", "tests/a.test.js > T > x", "javascript_project.js"] }[language];
  const request: ProjectRunRequest = {
    language,
    baseFiles: [{ path: "pkg/a.py", content: "base" }],
    edits: [{ path: "pkg/a.py", content: "edit" }],
    editable: ["pkg/a.py"],
    testFiles: [{ path: `tests/${name}`, content: "test" }],
    tests: [test],
    detail: false,
  };

  it("is the one every run gets, apart from the command", () => {
    const { Image: image, Cmd: _cmd, ...reference } = sandboxConfigFor(language);
    expect(rest).toEqual(reference);
    expect(Image).toBe(image);
    expect(rest).toEqual((({ Image: _i, Cmd: _c, ...python }) => python)(sandboxConfigFor("python3")));
  });

  it("keeps the project out of the directory the sandbox user owns", () => {
    // In /home/runner, running code could move the project aside and swap in its own tests.
    expect(Cmd.join(" ")).toContain(`/opt/harness/${harnessFile}`);
    expect(Cmd.join(" ")).not.toContain("/home/runner");
  });

  it("lists every directory first, then the candidate's files before the tests", () => {
    const names = projectArchive(request).map((f) => f.name);
    expect(names).toEqual([
      "harness/", "project/", "project/pkg/", "project/tests/",
      "project/pkg/a.py", "project/pkg/a.py", `project/tests/${name}`,
      `harness/${harnessFile}`, "harness/run.json",
    ]);
  });
});
