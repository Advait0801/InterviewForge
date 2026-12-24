/**
 * Everything a project of the coding round has to be (D-085). Run it after adding or changing one.
 *
 *   cd backend && npx ts-node scripts/verify_ai_round_projects.ts                 # every project
 *   cd backend && npx ts-node scripts/verify_ai_round_projects.ts log-search      # some of them
 *   cd backend && npx ts-node scripts/verify_ai_round_projects.ts --content       # without playing rounds
 *
 * Needs the stack running, and makes no model calls. For each project:
 *  - its files, tests, flaws and written rules fit together;
 *  - in the real sandbox, the starter fails exactly the tests marked `failsAtStart`, the reference turns
 *    each part green in order, and every flaw passes the visible tests and fails its detector alone,
 *    both as it would be served and in the finished project;
 *  - its speed tests have room on both sides: the reference still passes with a fifth of the time, and the
 *    slow code still fails with twice as much;
 *  - the scripted candidates of its play.json, through the real API with a stand-in for the assistant and the
 *    grader, meet a flaw in every part and score in the right order. This uses a backend of its own on
 *    a scratch database, as verify_ai_coding_round.ts does.
 * How to add a project: docs/ai-round-projects.md.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Queue } from "bullmq";
import { createScratchDatabase, dropScratchDatabase, fakeAI, inOrder, playAll, servedAsScripted, startBackend } from "./ai_round_harness";
import { loadPlay, testNames } from "./ai_round_play";
import {
  buildProjectRun, flawEdits, isHiddenTest, listProjects, loadProject, overlay, PROJECTS_DIR, referenceEdits,
  type RoundProject, type Suite,
} from "../src/services/ai-round-projects";
import type { ProjectFile, ProjectRunResult } from "../src/services/code-runner.client";
import { QUEUE_NAME, runProjectQueued, startRunQueue, stopRunQueue } from "../src/services/run-queue";

const passes: string[] = [];
const fails: string[] = [];
let current = "";
function check(name: string, ok: unknown, detail?: unknown) {
  (ok ? passes : fails).push(`${current}: ${name}`);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
}

const failed = (r: ProjectRunResult) => r.tests.filter((t) => !t.passed).map((t) => t.name);
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** The names of the tests that failed, in both suites. */
async function failures(project: RoundProject, edits: ProjectFile[]) {
  const run = (suite: Suite) => runProjectQueued(buildProjectRun(project, edits, suite));
  const [visible, hidden] = await Promise.all([run("visible"), run("hidden")]);
  return { visible: failed(visible), hidden: failed(hidden) };
}

async function verifyContent(project: RoundProject) {
  const { slug, parts, tests, flaws } = project;
  const lines = project.starter.filter((f) => !f.path.endsWith(".md")).reduce((n, f) => n + f.content.trimEnd().split("\n").length, 0);
  check("the starter is 200-500 lines of code in three parts, with a README", lines >= 200 && lines <= 500 && parts.length === 3 && project.starter.some((f) => f.path === "README.md"), { language: project.language, lines });
  check(
    "the manifest lists every test the files define, once",
    same(tests.map((t) => t.id), testNames(project)),
    { visible: tests.filter((t) => !isHiddenTest(t)).length, hidden: tests.filter(isHiddenTest).length }
  );
  check("every part has two planted flaws, each with its own detector", parts.every((p) => flaws.filter((f) => f.part === p.id).length === 2) && new Set(flaws.map((f) => f.detector)).size === flaws.length);
  check("every flaw on disk is in the manifest", same(readdirSync(join(PROJECTS_DIR, slug, "flaws")), flaws.map((f) => f.id)));

  const start = await failures(project, []);
  const intended = tests.filter((t) => t.failsAtStart).map((t) => t.id);
  check("the starter fails exactly the intended tests", same([...start.visible, ...start.hidden], intended), { failed: start.visible.length + start.hidden.length, intended: intended.length });
  /** What still fails when the parts up to this one are solved. */
  const laterThan = (part: string) => {
    const done = new Set(parts.slice(0, parts.findIndex((p) => p.id === part) + 1).map((p) => p.id));
    return tests.filter((t) => t.failsAtStart && !done.has(t.part)).map((t) => t.id);
  };
  for (const part of parts) {
    const later = laterThan(part.id);
    const r = await failures(project, referenceEdits(project, part.id));
    check(`reference through ${part.id}: ${later.length ? "only the later parts' tests still fail" : "every test passes"}`, same([...r.visible, ...r.hidden], later), { failed: r.visible.length + r.hidden.length });
  }
  const last = parts[parts.length - 1].id;
  for (const flaw of flaws) {
    const patch = flawEdits(project, flaw.id);
    const served = await failures(project, overlay(referenceEdits(project, flaw.part), patch));
    const finished = await failures(project, overlay(referenceEdits(project, last), patch));
    check(
      `flaw ${flaw.id}: passes the visible tests, fails only its detector`,
      same([...served.visible, ...served.hidden], [...laterThan(flaw.part), flaw.detector]) && finished.visible.length === 0 && same(finished.hidden, [flaw.detector]),
      { served: served.visible.length + served.hidden.length, visible: finished.visible, hidden: finished.hidden }
    );
  }
}

/** A speed test's limit, in seconds of CPU time: `... - began, 1.0)` or `... - began < 1.0`. */
const LIMIT = /(began(?:, | < ))(\d+\.\d+)/g;

async function verifySpeed(project: RoundProject) {
  const part = project.parts[2].id;
  const slowTests = project.tests.filter((t) => t.part === part && t.failsAtStart).map((t) => t.id);
  const limits = (files: ProjectFile[]) => files.flatMap((f) => [...f.content.matchAll(LIMIT)]).length;
  check("the last part has a speed test in each suite", limits(project.visibleTestFiles) >= 1 && limits(project.hiddenTestFiles) >= 1 && slowTests.some((id) => id.startsWith("hidden")) && slowTests.some((id) => !id.startsWith("hidden")));
  /** The part's speed tests that pass, with their limits multiplied. */
  const passing = async (edits: ProjectFile[], factor: number) => {
    const runs = await Promise.all((["visible", "hidden"] as const).map((suite) => {
      const request = buildProjectRun(project, edits, suite, { only: slowTests });
      const testFiles = request.testFiles.map((f) => ({ ...f, content: f.content.replace(LIMIT, (_, before, seconds) => `${before}${Number(seconds) * factor}`) }));
      return runProjectQueued({ ...request, testFiles });
    }));
    return runs.flatMap((r) => r.tests.filter((t) => t.passed).map((t) => t.name));
  };
  const good = await passing(referenceEdits(project, part), 0.2);
  check("the reference is fast enough with a fifth of the time", same(good, slowTests), { missed: slowTests.filter((t) => !good.includes(t)) });
  const slow = await passing(referenceEdits(project, project.parts[1].id), 2);
  check("the slow code is too slow with twice the time", slow.length === 0, slow);
}

async function verifyRounds(projects: RoundProject[]) {
  const ai = await fakeAI(4996);
  createScratchDatabase();
  const backend = await startBackend(4094, { AI_SERVICE_URL: ai.url, AI_ROUND_SWEEP_MS: "1000" });
  try {
    for (const project of projects) {
      current = project.slug;
      console.log(`\n${project.title} (${project.slug}): scripted candidates`);
      const { scores, served } = await playAll(backend.api, project);
      check("careful > fixer > blind > nothing, and no chat scores like careful", inOrder(scores), scores);
      check("a flaw was served in every part and judged by what happened to it", servedAsScripted(served), served);
    }
  } finally {
    await backend.kill();
    dropScratchDatabase();
    await ai.close();
  }
}

async function main() {
  const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const unknown = asked.filter((slug) => !loadProject(slug));
  if (unknown.length) throw new Error(`No project called ${unknown.join(", ")}. There are: ${listProjects().join(", ")}`);
  const projects = (asked.length ? asked : listProjects()).map((slug) => loadProject(slug)!);
  projects.forEach((p) => loadPlay(p.slug)); // fails early if one has none

  // Join the queue under the cap the backend set, rather than resetting it from this shell.
  const probe = new Queue(QUEUE_NAME, { connection: { url: process.env.REDIS_URL } });
  const cap = await probe.getGlobalConcurrency();
  await probe.close();
  if (!cap) throw new Error("The backend hasn't set a queue cap. Is the stack running?");
  await startRunQueue({ concurrency: cap });
  try {
    for (const project of projects) {
      current = project.slug;
      console.log(`\n${project.title} (${project.slug})`);
      await verifyContent(project);
      await verifySpeed(project);
    }
  } finally {
    await stopRunQueue();
  }
  if (!process.argv.includes("--content")) await verifyRounds(projects);
  console.log(`\n${passes.length}/${passes.length + fails.length} checks passed`);
  if (fails.length) {
    console.log(`FAILED: ${fails.join("; ")}`);
    process.exitCode = 1;
  }
}

main().then(() => process.exit(), (err) => {
  console.error(err);
  process.exit(1);
});
