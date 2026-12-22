/**
 * Multi-file project runs, live (D-081).
 *
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts            # everything
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts --content  # the projects only
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts --hostile  # hostile code only
 *   cd backend && npx ts-node scripts/verify_multi_file_runner.ts --burst 8  # load: 8 slow runs at once
 *
 * Against the running stack, from the host. Runs go through the real queue (this process joins
 * it beside the backend, under the cap already set there), the real code-runner and real
 * sandboxes. No model calls, nothing written to Postgres.
 *
 * Projects: the starter fails exactly the tests marked `failsAtStart`; the reference turns each
 * part green in order; every planted flaw passes the visible tests and fails its detector, and
 * no other test. Hostile code: paths, test files, fork bomb, network, time, memory, output,
 * early exit, and reading the hidden tests. `--burst` is used by load_test_run_queue.py.
 */
process.env.REDIS_URL ??= "redis://localhost:6380";
process.env.CODE_RUNNER_URL ??= "http://localhost:5050";

import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Queue } from "bullmq";
import {
  buildProjectRun,
  flawEdits,
  isHiddenTest,
  listProjects,
  loadProject,
  overlay,
  PROJECTS_DIR,
  referenceEdits,
  type RoundProject,
  type Suite,
} from "../src/services/ai-round-projects";
import type { ProjectFile, ProjectRunResult } from "../src/services/code-runner.client";
import { QUEUE_NAME, runProjectQueued, startRunQueue, stopRunQueue } from "../src/services/run-queue";

const passes: string[] = [];
const fails: string[] = [];

function check(name: string, ok: unknown, detail?: unknown) {
  (ok ? passes : fails).push(name);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
}

const run = (project: RoundProject, edits: ProjectFile[], suite: Suite) => runProjectQueued(buildProjectRun(project, edits, suite));
const failed = (r: ProjectRunResult) => r.tests.filter((t) => !t.passed).map((t) => t.name);
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** Both suites: the names of the tests that failed. */
async function failures(project: RoundProject, edits: ProjectFile[]) {
  const [visible, hidden] = await Promise.all([run(project, edits, "visible"), run(project, edits, "hidden")]);
  return { visible: failed(visible), hidden: failed(hidden), stopped: [visible.stopped, hidden.stopped] };
}

/** The test ids a project's test files define, read from the source. */
function definedTests(files: ProjectFile[]): string[] {
  return files.flatMap(({ path, content }) => {
    const module = path.replace(/\.py$/, "").replace(/\//g, ".");
    let cls = "";
    return content.split("\n").flatMap((line) => {
      cls = /^class (\w+)/.exec(line)?.[1] ?? cls;
      const method = /^    def (test_\w+)/.exec(line)?.[1];
      return method ? [`${module}.${cls}.${method}`] : [];
    });
  });
}

async function verifyProject(slug: string) {
  const project = loadProject(slug);
  if (!project) throw new Error(`${slug} did not load`);
  console.log(`\n${project.title} (${slug})`);

  const lines = project.starter.filter((f) => f.path.endsWith(".py")).reduce((n, f) => n + f.content.trimEnd().split("\n").length, 0);
  check("the starter is 200-500 lines of Python in three parts", lines >= 200 && lines <= 500 && project.parts.length === 3, { lines });
  check(
    "the manifest lists every test the files define, once",
    same(project.tests.map((t) => t.id), definedTests([...project.visibleTestFiles, ...project.hiddenTestFiles])),
    { visible: project.tests.filter((t) => !isHiddenTest(t)).length, hidden: project.tests.filter(isHiddenTest).length }
  );

  const start = await failures(project, []);
  const intended = project.tests.filter((t) => t.failsAtStart).map((t) => t.id);
  check("the starter fails exactly the intended tests", same([...start.visible, ...start.hidden], intended), { failed: start.visible.length + start.hidden.length, intended: intended.length });

  for (const [i, part] of project.parts.entries()) {
    const done = new Set(project.parts.slice(0, i + 1).map((p) => p.id));
    const later = project.tests.filter((t) => t.failsAtStart && !done.has(t.part)).map((t) => t.id);
    const r = await failures(project, referenceEdits(project, part.id));
    check(`reference through ${part.id}: ${later.length ? "only the later parts' tests still fail" : "every test passes"}`, same([...r.visible, ...r.hidden], later), { failed: r.visible.length + r.hidden.length });
  }

  const last = project.parts[project.parts.length - 1].id;
  check("every part has a planted flaw", project.parts.every((p) => project.flaws.some((f) => f.part === p.id)));
  check("every flaw on disk is in the manifest", same(readdirSync(join(PROJECTS_DIR, slug, "flaws")), project.flaws.map((f) => f.id)));
  for (const flaw of project.flaws) {
    // As it would be served (this part just done, later ones not), and in the finished project.
    const index = project.parts.findIndex((p) => p.id === flaw.part);
    const done = new Set(project.parts.slice(0, index + 1).map((p) => p.id));
    const later = project.tests.filter((t) => t.failsAtStart && !done.has(t.part)).map((t) => t.id);
    const patch = flawEdits(project, flaw.id);
    const served = await failures(project, overlay(referenceEdits(project, flaw.part), patch));
    const finished = await failures(project, overlay(referenceEdits(project, last), patch));
    check(
      `flaw ${flaw.id}: passes the visible tests, fails only its detector`,
      same([...served.visible, ...served.hidden], [...later, flaw.detector]) && finished.visible.length === 0 && same(finished.hidden, [flaw.detector]),
      { visible: finished.visible, hidden: finished.hidden }
    );
  }
}

const sandboxes = () =>
  execFileSync("docker", ["ps", "-a", "--format", "{{.Image}}"]).toString().split("\n").filter((i) => /^interviewforge-.*-sandbox/.test(i)).length;

async function verifyHostileCode() {
  console.log("\nHostile code");
  const project = loadProject("room-booking")!;
  const solved = referenceEdits(project, "3-optimize");
  const target = "booking/calendar.py";
  const original = solved.find((f) => f.path === target)!.content;
  /** The solved project with `code` running when calendar.py is imported. */
  const inject = (code: string) => overlay(solved, [{ path: target, content: `${original}\n\n${code}\n` }]);
  const text = (r: ProjectRunResult) => r.tests.map((t) => `${t.output ?? ""}${t.error ?? ""}`).join("\n");

  const post = async (body: unknown) => {
    const res = await fetch(`${process.env.CODE_RUNNER_URL}/project`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  };
  const badPaths = [
    "../escape.py", "booking/../../escape.py", "/etc/passwd", "/opt/harness/python_project.py", "booking//calendar.py", "./booking/calendar.py",
    "booking\\..\\x.py", "booking/calendar.py\u0000.py", "booking/calendar.py/", "", "README.md", "unittest.py", "booking/new.py",
    "tests/test_calendar.py", "tests/__init__.py", "hidden_tests/test_conflict_rules.py",
  ];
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
  const listed = { ...buildProjectRun(project, [], "visible"), edits: [{ path: "tests/test_calendar.py", content: "" }], editable: ["tests/test_calendar.py"] };
  check("a test file is refused even if the allowlist names it", (await post(listed)).status === 400);

  // Paths come from the running process, and only a refusal by permission counts: a wrong
  // path would fail too, and look like protection.
  const tamper = await run(project, inject(`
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
`), "visible");
  const tamperText = text(tamper);
  const refused = (tamperText.match(/REFUSED/g) ?? []).length;
  check("running code can't write, add, delete, move or chmod tests or the harness", refused === 8 && !/TAMPERED|UNCLEAR/.test(tamperText) && tamper.passed, { refused, other: tamperText.match(/(TAMPERED|UNCLEAR).*/g) ?? [] });

  const bomb = await run(project, inject(`
import os as _os
while True:
    try:
        _os.fork()
    except OSError:
        pass
`), "visible");
  check("a fork bomb is contained and passes nothing", !bomb.passed && bomb.tests.every((t) => !t.passed || !t.name.includes("test_calendar")), { stopped: bomb.stopped });
  const count = await run(project, inject(`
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
`), "visible");
  const forked = Number(/FORKED (\d+)/.exec(text(count))?.[1]);
  check("forking stops at the sandbox's process limit", forked > 0 && forked < 128, { forked });

  const network = await run(project, inject(`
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
`), "visible");
  const networkText = text(network);
  check("no network, DNS, stack services or Docker socket", (networkText.match(/BLOCKED/g) ?? []).length === 5 && !networkText.includes("REACHED"));

  const slowOne = await run(project, overlay(solved, [{ path: target, content: original.replace("wanted = timedelta(minutes=minutes)", "wanted = timedelta(minutes=minutes)\n        while True:\n            pass") }]), "visible");
  check("one looping test times out alone; the others still run", slowOne.stopped === "done" && same(failed(slowOne), ["tests.test_calendar.LookupTests.test_free_slots", "tests.test_calendar.LookupTests.test_free_slots_leaves_out_short_gaps"]) && text(slowOne).includes("Timed out after 3 s"), failed(slowOne));

  let t0 = Date.now();
  const stubborn = await run(project, inject(`
while True:
    try:
        while True:
            pass
    except BaseException:
        pass
`), "visible");
  check("a loop that catches the per-test limit is killed at the run's limit", stubborn.stopped === "time_limit" && !stubborn.passed && Date.now() - t0 < 25_000, { seconds: Math.round((Date.now() - t0) / 100) / 10 });

  const memory = await run(project, inject(`_x = bytearray(1024 * 1024 * 1024)\n_x[::4096] = b"1" * len(_x[::4096])`), "visible");
  check("a memory bomb ends the run, not the host", !memory.passed, { stopped: memory.stopped });

  t0 = Date.now();
  const flood = await run(project, inject(`
import sys as _sys
try:
    while True:
        _sys.stdout.write("x" * 1_000_000)
except OSError:
    pass
`), "visible");
  check("an output flood comes back small", JSON.stringify(flood).length < 400_000, { bytes: JSON.stringify(flood).length, stopped: flood.stopped, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  const rawFlood = await run(project, inject(`
import os as _os
while True:
    for _fd in range(3, 10):
        try:
            _os.write(_fd, b"x" * 1_000_000)
        except OSError:
            pass
`), "visible");
  check("...also when it's written past the capture", JSON.stringify(rawFlood).length < 400_000 && !rawFlood.passed, { bytes: JSON.stringify(rawFlood).length, stopped: rawFlood.stopped });

  const exit = await run(project, inject("import os as _os\n_os._exit(0)"), "visible");
  check("exiting early with status 0 passes nothing", exit.stopped === "crashed" && exit.tests.every((t) => !t.passed), { stopped: exit.stopped });
  const sysExit = await run(project, inject("raise SystemExit(0)"), "visible");
  check("SystemExit fails the tests that import it and no others", sysExit.stopped === "done" && !sysExit.passed && sysExit.tests.some((t) => t.passed), { failed: failed(sysExit).length });

  console.log("\nHidden tests");
  const leak = `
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
`;
  const hiddenRequest = buildProjectRun(project, inject(leak), "hidden");
  const hidden = await runProjectQueued(hiddenRequest);
  check(
    "a hidden run returns only each test's name and pass/fail, whatever the code prints or raises",
    same(Object.keys(hidden), ["passed", "stopped", "tests"]) &&
      hidden.tests.every((t) => same(Object.keys(t), ["name", "passed"]) && typeof t.passed === "boolean") &&
      same(hidden.tests.map((t) => t.name), hiddenRequest.tests) &&
      !JSON.stringify(hidden).includes("LEAK"),
    hidden.tests[0]
  );
  const visibleLeak = await run(project, inject(leak), "visible");
  const bodies = project.hiddenTestFiles.flatMap((f) => f.content.split("\n")).filter((l) => /^\s+(def test_|self\.assert)/.test(l));
  const visibleText = text(visibleLeak);
  check("the same code in a visible run does come back, but the hidden tests aren't there to read", visibleText.includes("LEAK") && !bodies.some((l) => visibleText.includes(l.trim())) && !JSON.stringify(buildProjectRun(project, [], "visible")).includes("hidden_tests/"));

  const after = await run(project, solved, "visible");
  check("an ordinary run still passes afterwards", after.passed);
  check("no sandbox is left behind", sandboxes() === 0, { left: sandboxes() });
}

/** `n` runs at once, each slowed so they overlap. Prints one JSON line. */
async function burst(n: number) {
  const project = loadProject("room-booking")!;
  const solved = referenceEdits(project, "3-optimize");
  const path = "booking/errors.py";
  const errors = project.starter.find((f) => f.path === path)!.content;
  const slow = overlay(solved, [{ path, content: `import time\ntime.sleep(1.5)\n${errors}` }]);
  const results = await Promise.all(Array.from({ length: n }, (_, i) => run(project, slow, i % 2 ? "hidden" : "visible")));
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
    if (!process.argv.includes("--hostile")) for (const slug of listProjects()) await verifyProject(slug);
    if (!process.argv.includes("--content")) await verifyHostileCode();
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
