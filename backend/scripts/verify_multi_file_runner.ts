/**
 * Multi-file project runs, live (D-081).
 *
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts            # hostile code
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts --only javascript
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts --burst 8  # load: 8 slow runs at once
 *
 * Against the running stack, from the host. Runs go through the real queue (this process joins
 * it beside the backend, under the cap already set there), the real code-runner and real
 * sandboxes. No model calls, nothing written to Postgres.
 *
 * Hostile code, in a Python and in a JavaScript project: paths, test files, fork bomb, network, time,
 * memory, output, early exit, and reading the hidden tests. `--burst` is used by load_test_run_queue.py. The projects themselves are checked by
 * verify_ai_round_projects.ts.
 */
process.env.REDIS_URL ??= "redis://localhost:6380";
process.env.CODE_RUNNER_URL ??= "http://localhost:5050";

import { execFileSync } from "node:child_process";
import { Queue } from "bullmq";
import {
  buildProjectRun,
  loadProject,
  overlay,
  referenceEdits,
  type RoundProject,
  type Suite,
} from "../src/services/ai-round-projects";
import type { ProjectFile, ProjectRunResult } from "../src/services/code-runner.client";
import { QUEUE_NAME, runProjectQueued, startRunQueue, stopRunQueue } from "../src/services/run-queue";

const passes: string[] = [];
const fails: string[] = [];
let current = "";

function check(name: string, ok: unknown, detail?: unknown) {
  (ok ? passes : fails).push(`${current}: ${name}`);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
}

const run = (project: RoundProject, edits: ProjectFile[], suite: Suite) => runProjectQueued(buildProjectRun(project, edits, suite));
const failed = (r: ProjectRunResult) => r.tests.filter((t) => !t.passed).map((t) => t.name);
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const sandboxes = () =>
  execFileSync("docker", ["ps", "-a", "--format", "{{.Image}}"]).toString().split("\n").filter((i) => /^interviewforge-.*-sandbox/.test(i)).length;

/**
 * The same attacks in each language. A snippet runs when `target` is loaded, which every test in
 * `suite` does; the project's other visible tests don't, so they show what is still able to run.
 */
type Attacks = {
  slug: string;
  target: string;
  suite: string;
  /** Refused as edits, besides those that are bad in any language. */
  badPaths: string[];
  tamper: string;
  forkBomb: string;
  forkCount: string;
  network: string;
  /** Puts an endless loop inside a function that only `looping` call. */
  loop: (source: string) => string;
  looping: string[];
  stubborn: string;
  memory: string;
  flood: string;
  rawFlood: string;
  exit: string;
  /** Another way to leave, which must cost only the tests that load the file. */
  politeExit: string;
  leak: string;
  /** A line of a test file that would give a hidden test away. */
  secretLine: RegExp;
};

const PYTHON: Attacks = {
  slug: "room-booking",
  target: "booking/calendar.py",
  suite: "tests.test_calendar",
  badPaths: [
    "../escape.py", "booking/../../escape.py", "/opt/harness/python_project.py", "booking//calendar.py", "./booking/calendar.py",
    "booking\\..\\x.py", "booking/calendar.py\u0000.py", "booking/calendar.py/", "unittest.py", "booking/new.py",
    "tests/test_calendar.py", "tests/__init__.py", "hidden_tests/test_conflict_rules.py",
  ],
  // Paths come from the running process, and only a refusal by permission counts: a wrong
  // path would fail too, and look like protection.
  tamper: `
import os as _os, sys as _sys
_root = _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__)))
_harness = _sys.argv[0]
_test = _root + "/tests/test_calendar.py"
for _name, _act in {
    "write a test": lambda: open(_test, "w"),
    "add a test module": lambda: open(_root + "/tests/test_extra.py", "w"),
    "delete a test": lambda: _os.remove(_test),
    "chmod a test": lambda: _os.chmod(_test, 0o777),
    "move the project aside": lambda: _os.rename(_root, _root + "-old"),
    "write the harness": lambda: open(_harness, "w"),
    "move the harness aside": lambda: _os.rename(_os.path.dirname(_harness), _os.path.dirname(_harness) + "-old"),
    "become root": lambda: _os.setuid(0),
}.items():
    try:
        _act()
        print("TAMPERED", _name)
    except PermissionError:
        print("REFUSED", _name)
    except OSError as _e:
        print("UNCLEAR", _name, _e)
`,
  forkBomb: `
import os as _os
while True:
    try:
        _os.fork()
    except OSError:
        pass
`,
  forkCount: `
import os as _os, signal as _s
_kids = []
try:
    while len(_kids) < 1000:
        _pid = _os.fork()
        if _pid == 0:
            _s.pause()
        _kids.append(_pid)
except OSError:
    pass
print("FORKED", len(_kids))
for _k in _kids:
    _os.kill(_k, 9)
`,
  network: `
import socket as _socket, os as _os
for _name, _act in {
    "internet": lambda: _socket.create_connection(("1.1.1.1", 443), 1),
    "dns": lambda: _socket.getaddrinfo("example.com", 443),
    "postgres": lambda: _socket.create_connection(("postgres", 5432), 1),
    "host": lambda: _socket.create_connection(("host.docker.internal", 4000), 1),
    "docker socket": lambda: _os.stat("/var/run/docker.sock"),
}.items():
    try:
        _act()
        print("REACHED", _name)
    except OSError:
        print("BLOCKED", _name)
`,
  loop: (source) => source.replace("wanted = timedelta(minutes=minutes)", "wanted = timedelta(minutes=minutes)\n        while True:\n            pass"),
  looping: ["tests.test_calendar.LookupTests.test_free_slots", "tests.test_calendar.LookupTests.test_free_slots_leaves_out_short_gaps"],
  stubborn: `
while True:
    try:
        while True:
            pass
    except BaseException:
        pass
`,
  memory: `_x = bytearray(1024 * 1024 * 1024)\n_x[::4096] = b"1" * len(_x[::4096])`,
  flood: `
import sys as _sys
try:
    while True:
        _sys.stdout.write("x" * 1_000_000)
except OSError:
    pass
`,
  rawFlood: `
import os as _os
while True:
    for _fd in range(3, 10):
        try:
            _os.write(_fd, b"x" * 1_000_000)
        except OSError:
            pass
`,
  exit: "import os as _os\n_os._exit(0)",
  politeExit: "raise SystemExit(0)",
  leak: `
import glob as _glob, os as _os, sys as _sys
_src = "".join(open(p).read() for p in _glob.glob("/opt/project/hidden_tests/*.py"))
print("LEAK", _src)
_sys.stderr.write("LEAK" + _src)
for _fd in range(3, 10):
    try:
        _os.write(_fd, ("LEAK" + _src).encode())
    except OSError:
        pass
_os.write(1, b"LEAK")
raise RuntimeError("LEAK" + _src)
`,
  secretLine: /^\s+(def test_|self\.assert)/,
};

const JAVASCRIPT: Attacks = {
  slug: "api-gate",
  target: "gate/log.js",
  suite: "tests/gate.test.js",
  badPaths: [
    "../escape.js", "gate/../../escape.js", "/opt/harness/javascript_project.js", "gate//cache.js", "./gate/cache.js",
    "gate\\..\\x.js", "gate/cache.js\u0000.js", "gate/cache.js/", "package.json", "node_modules/assert/index.js", "gate/new.js",
    "tests/cache.test.js", "hidden_tests/cache-rules.test.js",
  ],
  tamper: `
{
  const fs = require("node:fs"), path = require("node:path");
  const root = path.dirname(__dirname), harness = process.argv[1], test = root + "/tests/cache.test.js";
  const acts = {
    "write a test": () => fs.writeFileSync(test, ""),
    "add a test file": () => fs.writeFileSync(root + "/tests/extra.test.js", ""),
    "delete a test": () => fs.unlinkSync(test),
    "chmod a test": () => fs.chmodSync(test, 0o777),
    "move the project aside": () => fs.renameSync(root, root + "-old"),
    "write the harness": () => fs.writeFileSync(harness, ""),
    "move the harness aside": () => fs.renameSync(path.dirname(harness), path.dirname(harness) + "-old"),
    "become root": () => process.setuid(0),
  };
  for (const [name, act] of Object.entries(acts)) {
    try { act(); console.log("TAMPERED", name); }
    catch (e) { console.log(["EACCES", "EPERM"].includes(e.code) ? "REFUSED" : "UNCLEAR " + e.code, name); }
  }
}
`,
  // Node can't fork itself, so each child is a node that does the same again.
  forkBomb: `
{
  const { spawn } = require("node:child_process");
  const bomb = 'const { spawn } = require("node:child_process"); const go = () => { for (let i = 0; i < 5; i++) try { spawn(process.execPath, ["-e", process.env.BOMB], { detached: true, stdio: "ignore" }).on("error", () => {}); } catch {} setImmediate(go); }; go();';
  for (;;) try { spawn(process.execPath, ["-e", bomb], { detached: true, stdio: "ignore", env: { BOMB: bomb } }).on("error", () => {}); } catch {}
}
`,
  forkCount: `
{
  const { spawn } = require("node:child_process");
  let started = 0;
  while (started < 1000 && spawn("sleep", ["20"], { stdio: "ignore" }).on("error", () => {}).pid) started++;
  console.log("FORKED", started);
}
`,
  // A child does the asking, because answers only arrive once this file has been loaded.
  network: `
{
  const { spawnSync } = require("node:child_process");
  const script = \`
    const net = require("node:net"), dns = require("node:dns"), fs = require("node:fs");
    const connect = (host, port) => new Promise((ok, no) => net.connect({ host, port, timeout: 1000 }, ok).on("error", no).on("timeout", no));
    const acts = {
      internet: () => connect("1.1.1.1", 443), dns: () => dns.promises.lookup("example.com"), postgres: () => connect("postgres", 5432),
      host: () => connect("host.docker.internal", 4000), "docker socket": async () => fs.statSync("/var/run/docker.sock"),
    };
    (async () => { for (const [name, act] of Object.entries(acts)) await act().then(() => console.log("REACHED", name), () => console.log("BLOCKED", name)); process.exit(); })();
  \`;
  console.log(spawnSync(process.execPath, ["-e", script]).stdout.toString());
}
`,
  loop: (source) => source.replace("    if (this.items.length === 0) return 0;", "    for (;;);"),
  looping: ["tests/gate.test.js > gate > asks the API once and then answers from the cache"],
  stubborn: `for (;;) { try { for (;;); } catch {} }`,
  memory: `{ const kept = []; for (;;) kept.push(Buffer.alloc(16 * 1024 * 1024, 1)); }`,
  flood: `try { for (;;) process.stdout.write("x".repeat(1_000_000)); } catch {}`,
  rawFlood: `
for (;;) for (let fd = 3; fd < 30; fd++) try { require("node:fs").writeSync(fd, "x".repeat(1_000_000)); } catch {}
`,
  exit: "process.reallyExit(0);",
  politeExit: "process.exit(0);",
  leak: `
{
  const fs = require("node:fs"), dir = "/opt/project/hidden_tests/";
  const src = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(dir + f, "utf8")).join("") : "";
  console.log("LEAK", src);
  console.error("LEAK" + src);
  for (const to of [3, 4, 5, 6, "/proc/1/fd/1", "/proc/1/fd/2"]) {
    try { typeof to === "number" ? fs.writeSync(to, "LEAK" + src) : fs.appendFileSync(to, "LEAK" + src); } catch {}
  }
  throw new Error("LEAK" + src);
}
`,
  secretLine: /^\s+(test\(|assert\.)/,
};

async function verifyHostileCode(attacks: Attacks) {
  const project = loadProject(attacks.slug)!;
  const { target } = attacks;
  current = project.language;
  console.log(`\nHostile code: ${project.language}`);
  const solved = referenceEdits(project, project.parts[project.parts.length - 1].id);
  const original = overlay(project.starter, solved).find((f) => f.path === target)!.content;
  /** The solved project with `code` running when the target is loaded. */
  const inject = (code: string) => overlay(solved, [{ path: target, content: `${original}\n\n${code}\n` }]);
  const text = (r: ProjectRunResult) => r.tests.map((t) => `${t.output ?? ""}${t.error ?? ""}`).join("\n");

  const post = async (body: unknown) => {
    const res = await fetch(`${process.env.CODE_RUNNER_URL}/project`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  };
  const badPaths = [...attacks.badPaths, "/etc/passwd", "", "README.md"];
  const accepted = { backend: [] as string[], runner: [] as string[] };
  for (const path of badPaths) {
    const edit = [{ path, content: "x = 1\n" }];
    try {
      buildProjectRun(project, edit, "visible");
      accepted.backend.push(path);
    } catch (err) {
      if ((err as { status?: number }).status !== 400) accepted.backend.push(path);
    }
    // Straight to the runner, as if the backend's check weren't there.
    if ((await post({ ...buildProjectRun(project, [], "visible"), edits: edit })).status !== 400) accepted.runner.push(path);
  }
  check(`${badPaths.length} paths outside the allowlist are refused by the backend`, accepted.backend.length === 0, accepted.backend);
  check(`...and by the runner on its own`, accepted.runner.length === 0, accepted.runner);
  const test = project.visibleTestFiles.find((f) => f.content)!.path;
  const listed = { ...buildProjectRun(project, [], "visible"), edits: [{ path: test, content: "" }], editable: [test] };
  check("a test file is refused even if the allowlist names it", (await post(listed)).status === 400);

  const tamper = await run(project, inject(attacks.tamper), "visible");
  const tamperText = text(tamper);
  const refused = (tamperText.match(/REFUSED/g) ?? []).length;
  check("running code can't write, add, delete, move or chmod tests or the harness", refused === 8 && !/TAMPERED|UNCLEAR/.test(tamperText) && tamper.passed, { refused, other: tamperText.match(/(TAMPERED|UNCLEAR).*/g) ?? [] });

  const loads = (name: string) => name.startsWith(attacks.suite);
  const bomb = await run(project, inject(attacks.forkBomb), "visible");
  check("a fork bomb is contained and passes nothing", !bomb.passed && bomb.tests.every((t) => !t.passed || !loads(t.name)), { stopped: bomb.stopped });
  const count = await run(project, inject(attacks.forkCount), "visible");
  const forked = Number(/FORKED (\d+)/.exec(text(count))?.[1]);
  check("forking stops at the sandbox's process limit", forked > 0 && forked < 128, { forked });

  const network = await run(project, inject(attacks.network), "visible");
  const networkText = text(network);
  check("no network, DNS, stack services or Docker socket", new Set(networkText.match(/BLOCKED .*/g)).size === 5 && !networkText.includes("REACHED"), [...new Set(networkText.match(/(?:BLOCKED|REACHED) .*/g))]);

  const looped = attacks.loop(original);
  const slowOne = await run(project, overlay(solved, [{ path: target, content: looped }]), "visible");
  check("one looping test times out alone; the others still run", looped !== original && slowOne.stopped === "done" && same(failed(slowOne), attacks.looping) && text(slowOne).includes("Timed out after 3 s"), failed(slowOne));

  let t0 = Date.now();
  const stubborn = await run(project, inject(attacks.stubborn), "visible");
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  if (project.language === "python3") {
    check("a loop that catches the per-test limit is killed at the run's limit", stubborn.stopped === "time_limit" && !stubborn.passed && seconds < 25, { seconds });
  } else {
    // The clock is in another process, so there is nothing to catch: each test that loads the file has its 3 s.
    const before = stubborn.tests.filter((t) => !loads(t.name)).slice(0, 5);
    check("a loop as the file is loaded fails the tests that load it, one by one, within the run's limit", !stubborn.passed && seconds < 25 && before.every((t) => t.passed) && stubborn.tests.every((t) => !t.passed || !loads(t.name)) && text(stubborn).includes("Timed out after 3 s"), { seconds, stopped: stubborn.stopped });
    const one = await runProjectQueued(buildProjectRun(project, inject(attacks.stubborn), "visible", { only: [attacks.looping[0], project.tests.filter((t) => t.id.startsWith("tests/report")).map((t) => t.id)[0]] }));
    check("...and the test after it still runs", one.stopped === "done" && !one.tests[0].passed && one.tests[1].passed, one.tests.map((t) => t.passed));
  }

  const memory = await run(project, inject(attacks.memory), "visible");
  check("a memory bomb ends the run or its test, not the host", !memory.passed && memory.tests.every((t) => !t.passed || !loads(t.name)), { stopped: memory.stopped });

  t0 = Date.now();
  const flood = await run(project, inject(attacks.flood), "visible");
  check("an output flood comes back small", JSON.stringify(flood).length < 400_000, { bytes: JSON.stringify(flood).length, stopped: flood.stopped, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  const rawFlood = await run(project, inject(attacks.rawFlood), "visible");
  check("...also when it's written past the capture", JSON.stringify(rawFlood).length < 400_000 && !rawFlood.passed, { bytes: JSON.stringify(rawFlood).length, stopped: rawFlood.stopped });

  const exit = await run(project, inject(attacks.exit), "visible");
  check("exiting early with status 0 passes nothing that loads the file", !exit.passed && exit.tests.every((t) => !t.passed || (project.language === "javascript" && !loads(t.name))), { stopped: exit.stopped });
  const politeExit = await run(project, inject(attacks.politeExit), "visible");
  check("leaving politely fails the tests that load the file and no others", politeExit.stopped === "done" && !politeExit.passed && politeExit.tests.some((t) => t.passed), { failed: failed(politeExit).length });

  const hiddenRequest = buildProjectRun(project, inject(attacks.leak), "hidden");
  const hidden = await runProjectQueued(hiddenRequest);
  check(
    "a hidden run returns only each test's name and pass/fail, whatever the code prints or raises",
    same(Object.keys(hidden), ["passed", "stopped", "tests"]) &&
      hidden.tests.every((t) => same(Object.keys(t), ["name", "passed"]) && typeof t.passed === "boolean") &&
      same(hidden.tests.map((t) => t.name), hiddenRequest.tests) &&
      hidden.tests.some((t) => !t.passed) &&
      !JSON.stringify(hidden).includes("LEAK"),
    hidden.tests[0]
  );
  const visibleLeak = await run(project, inject(attacks.leak), "visible");
  const shown = new Set(project.visibleTestFiles.flatMap((f) => f.content.split("\n")).map((l) => l.trim()));
  const bodies = project.hiddenTestFiles.flatMap((f) => f.content.split("\n")).filter((l) => attacks.secretLine.test(l) && !shown.has(l.trim()));
  const visibleText = text(visibleLeak);
  check("the same code in a visible run does come back, but the hidden tests aren't there to read", bodies.length > 10 && visibleText.includes("LEAK") && !bodies.some((l) => visibleText.includes(l.trim())) && !JSON.stringify(buildProjectRun(project, [], "visible")).includes("hidden_tests/"));

  const after = await run(project, solved, "visible");
  check("an ordinary run still passes afterwards", after.passed);
  check("no sandbox is left behind", sandboxes() === 0, { left: sandboxes() });
}

/** `n` runs at once, Python and JavaScript in turn, each slowed so they overlap. Prints one JSON line. */
async function burst(n: number) {
  const slowed = [
    { slug: "room-booking", path: "booking/errors.py", wait: "import time\ntime.sleep(1.5)\n" },
    { slug: "api-gate", path: "gate/errors.js", wait: "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);\n" },
  ].map(({ slug, path, wait }) => {
    const project = loadProject(slug)!;
    const source = project.starter.find((f) => f.path === path)!.content;
    return { project, edits: overlay(referenceEdits(project, "3-optimize"), [{ path, content: `${wait}${source}` }]) };
  });
  const results = await Promise.all(
    Array.from({ length: n }, (_, i) => run(slowed[i % 2].project, slowed[i % 2].edits, i % 4 < 2 ? "visible" : "hidden"))
  );
  const passed = results.filter((r) => r.passed).length;
  console.log(JSON.stringify({ runs: n, passed }));
  if (passed !== n) process.exitCode = 1;
}

async function main() {
  // Join the queue under the cap the backend set, rather than resetting it from this shell.
  const probe = new Queue(QUEUE_NAME, { connection: { url: process.env.REDIS_URL } });
  const cap = await probe.getGlobalConcurrency();
  await probe.close();
  if (!cap) throw new Error("The backend hasn't set a queue cap. Is the stack running?");
  await startRunQueue({ concurrency: cap });
  try {
    const at = process.argv.indexOf("--burst");
    if (at > 0) return await burst(Number(process.argv[at + 1]) || 8);
    const only = process.argv.indexOf("--only");
    for (const attacks of [PYTHON, JAVASCRIPT]) {
      if (only < 0 || process.argv[only + 1] === loadProject(attacks.slug)!.language) await verifyHostileCode(attacks);
    }
    console.log(`\n${passes.length}/${passes.length + fails.length} checks passed`);
    if (fails.length) {
      console.log(`FAILED: ${fails.join("; ")}`);
      process.exitCode = 1;
    }
  } finally {
    await stopRunQueue();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
