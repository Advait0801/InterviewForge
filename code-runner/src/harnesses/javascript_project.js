"use strict";
/**
 * Run a multi-file project's node:test tests and report one JSON line per test.
 *
 *     node javascript_project.js <run.json>
 *
 * run.json: { "root": dir, "tests": [ids], "detail": bool, "testTimeoutS": number }
 * An id is "tests/cache.test.js > group > name": a file, its describe() and its test().
 *
 * Each line is {"name", "passed"}, plus "error" and "output" when `detail` is set, as from
 * python_project.py. Lines are written as tests finish, so a run that is killed keeps the ones it had.
 *
 * A JavaScript loop can't be interrupted from its own thread. So the tests run in a child process, and
 * this one, which never loads project code, holds the clock: a test that takes too long, or takes the
 * process down with it, fails alone, and a new child carries on with the next one. An ordinary run is one
 * child from start to end.
 *
 * The child reports over a pipe of its own; whatever the project prints goes to a capture file.
 * The project's code runs in the child, so code that sets out to forge a result can: see
 * docs/DECISIONS.md, D-081.
 *
 * The test files are ordinary node:test files, but the child gives them its own small describe, test,
 * beforeEach and afterEach, because node's runner has no way to run chosen tests one at a time and say
 * how each went before the next begins. Anything else from node:test isn't there, and using it fails.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");

const MAX_ERROR = 4000;
const MAX_OUTPUT = 4000;
/** Longer than any honest line from the child. */
const MAX_LINE = 256 * 1024;
const REPORT_FD = 3;

const [, , configPath, firstTest, capturePath] = process.argv;
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
if (firstTest === undefined) supervise();
else runTests(Number(firstTest));

/** Everything, although the pipe may be full for a moment. */
function writeAll(fd, text) {
  let data = Buffer.from(text);
  while (data.length) {
    try {
      data = data.subarray(fs.writeSync(fd, data));
    } catch (err) {
      if (err.code !== "EAGAIN") throw err;
    }
  }
}

function captured(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buffer = Buffer.alloc(MAX_OUTPUT);
    const size = fs.readSync(fd, buffer, 0, MAX_OUTPUT, 0);
    fs.closeSync(fd);
    return buffer.toString("utf8", 0, size);
  } catch {
    return "";
  }
}

// ── the parent: starts children, keeps time, reports ─────────────────────────────────

function supervise() {
  const { tests, detail, testTimeoutS } = config;
  const capture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "run-")), "output");

  function report(index, { passed, error, output }) {
    const line = { name: tests[index], passed: passed === true };
    if (detail && typeof error === "string" && error) line.error = error.slice(0, MAX_ERROR);
    if (detail && typeof output === "string" && output) line.output = output.slice(0, MAX_OUTPUT);
    writeAll(1, `\n${JSON.stringify(line)}\n`);
  }

  function start(first) {
    if (first >= tests.length) process.exit(0); // the container, and anything left in it, ends here
    let current = first;
    let over = false;
    let timer;
    let pending = "";
    const out = fs.openSync(capture, "a");
    // Its own process group, so that what it started can be ended with it.
    const child = spawn(process.execPath, [__filename, configPath, String(first), capture], {
      cwd: config.root,
      stdio: ["ignore", out, out, "pipe"],
      detached: true,
    });
    fs.closeSync(out);

    /** This child is finished with. The test it was on failed with `error`, unless there is none to blame. */
    const end = (error) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
      if (error !== undefined) report(current++, { passed: false, error, output: captured(capture) });
      start(current);
    };
    const wind = () => {
      clearTimeout(timer);
      timer = setTimeout(() => end(`Timed out after ${testTimeoutS} s`), testTimeoutS * 1000);
    };

    child.on("error", (err) => end(`The tests couldn't be started: ${err.message}`));
    child.on("close", (code, signal) =>
      end(signal === "SIGKILL" ? "The process was killed, most likely because it used too much memory" : `The process ended before the test did (exit code ${code ?? signal})`)
    );
    child.stdio[REPORT_FD]?.on("error", () => undefined);
    child.stdio[REPORT_FD]?.on("data", (chunk) => {
      if (over) return;
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      if (pending.length > MAX_LINE) return end("The test wrote to the harness's own pipe");
      for (const line of lines) {
        let result;
        try {
          result = JSON.parse(line);
        } catch {
          continue;
        }
        if (result?.index !== current) continue;
        report(current, result);
        current += 1;
        if (current >= tests.length || result.last) return end();
        wind();
      }
    });
    wind();
  }
  start(0);
}

// ── the child: runs the project's code ───────────────────────────────────────────────

function runTests(first) {
  const { root, tests, detail } = config;
  const suites = new Map(); // file -> its registered tests
  let loading = null;

  const need = (ok, what) => {
    if (!ok) throw new Error(`Not supported in a project's tests: ${what}`);
  };
  const describe = (name, body, ...rest) => {
    need(loading && typeof body === "function" && !rest.length, "describe() with options, or outside a file");
    const outer = loading.group;
    loading.group = { names: [...outer.names, name], before: [...outer.before], after: [...outer.after] };
    need(body() === undefined, "an asynchronous describe()");
    loading.group = outer;
  };
  const test = (name, body, ...rest) => {
    need(loading && typeof body === "function" && !rest.length, "test() with options, or inside another test");
    const id = [...loading.group.names, name].join(" > ");
    need(!loading.tests.has(id), `two tests called ${id}`);
    loading.tests.set(id, { body, group: loading.group });
  };
  const beforeEach = (hook) => void loading.group.before.push(hook);
  const afterEach = (hook) => void loading.group.after.unshift(hook);
  const library = Object.assign(test, { test, it: test, describe, suite: describe, beforeEach, afterEach });

  const Module = require("node:module");
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "node:test" ? library : load.call(this, request, ...rest);
  };

  /** A file that fails to load is loaded again for its next test, and fails that one as well. */
  function testsOf(file) {
    if (!suites.has(file)) {
      const full = path.join(root, file);
      loading = { group: { names: [], before: [], after: [] }, tests: new Map() };
      try {
        delete require.cache[full];
        require(full);
        suites.set(file, loading.tests);
      } finally {
        loading = null;
      }
    }
    return suites.get(file);
  }

  async function run(id) {
    const [file, ...names] = id.split(" > ");
    const found = testsOf(file).get(names.join(" > "));
    if (!found) throw new Error("There is no such test");
    try {
      for (const hook of found.group.before) await hook();
      await found.body();
    } finally {
      for (const hook of found.group.after) await hook();
    }
  }

  let current = first;
  function send(passed, error, last = false) {
    const result = { index: current, passed, last };
    if (detail) Object.assign(result, { error, output: captured(capturePath) });
    // On a line of its own, even after something the project wrote here itself.
    writeAll(REPORT_FD, `\n${JSON.stringify(result)}\n`);
  }
  /** Thrown outside the test's own promise, by a timer for example: this process can't be trusted any more. */
  const stray = (err) => {
    send(false, describeError(err), true);
    process.reallyExit(1);
  };
  process.on("uncaughtException", stray);
  process.on("unhandledRejection", stray);

  (async () => {
    for (; current < tests.length; current++) {
      fs.truncateSync(capturePath);
      let error;
      let passed = false;
      try {
        await run(tests[current]);
        passed = true;
      } catch (err) {
        error = describeError(err);
      }
      send(passed, error);
    }
    process.reallyExit(0); // don't wait for timers the project left running
  })();
}

/** What went wrong, without the lines that are only the harness and node. The start says the most. */
function describeError(err) {
  let text;
  try {
    text = err instanceof Error && typeof err.stack === "string" ? err.stack : `Thrown: ${util.inspect(err)}`;
  } catch {
    text = "Something was thrown that can't be shown";
  }
  return text
    .split("\n")
    .filter((line) => !(/^\s+at /.test(line) && (line.includes("node:internal") || line.includes(__filename))))
    .join("\n")
    .slice(0, MAX_ERROR);
}
