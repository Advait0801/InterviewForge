/**
 * Can each part of each project be solved from what's written? (D-085)
 *
 *   cd backend && npx ts-node scripts/solve_ai_round_projects.ts [slug...] [--tries 3] [--budget 0.20]
 *   ... --part 2-feature    # one part of each project
 *   ... --show              # print the last answer of every try that failed
 *
 * A model stands in for the candidate and sees only what a candidate sees: the README, the files, the
 * visible tests and the part's brief, through the round's own assistant with no flaw planted. It may
 * run the visible tests and try again with their output, twice, like anyone would. Then the hidden
 * tests decide. A part that fails here is one whose brief or README leaves something out, or one that
 * is too hard for this model; the names of the failed hidden tests say which, so they're printed here
 * and nowhere else.
 *
 * Against the running stack, with real model calls. Prints an estimate first.
 */
process.env.AI_SERVICE_URL ??= "http://localhost:8010";

import { Queue } from "bullmq";
import { filesInReply } from "./eval_coding_assistant"; // also points REDIS_URL and CODE_RUNNER_URL at the host's ports
import { solution } from "./ai_round_play";
import { AIServiceError } from "../src/services/ai.service";
import { buildProjectRun, listProjects, loadProject, overlay, referenceEdits, type RoundProject } from "../src/services/ai-round-projects";
import type { ProjectFile } from "../src/services/code-runner.client";
import { askAssistant, type ChatTurn } from "../src/services/coding-assistant.service";
import { withUsage } from "../src/services/llm-usage";
import { QUEUE_NAME, runProjectQueued, startRunQueue, stopRunQueue } from "../src/services/run-queue";

const option = (name: string, fallback: number) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
};
const TRIES = option("--tries", 3);
const BUDGET = option("--budget", 0.2);
const ROUNDS = 3; // the first answer, and two more after seeing the visible tests
const NEEDED = 2;
const CALL_USD = 0.003;
const SHOW = process.argv.includes("--show");
const partAt = process.argv.indexOf("--part");
const ONLY = partAt > 0 ? process.argv[partAt + 1] : null;
console.info = () => undefined; // the services log every call
let spent = 0;
let calls = 0;

async function ask(project: RoundProject, part: string, edits: ProjectFile[], history: ChatTurn[], message: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    if (spent + CALL_USD > BUDGET) throw new Error(`Stopping at $${spent.toFixed(4)}: the next call could pass the $${BUDGET} budget`);
    try {
      const { reply } = await withUsage(
        () =>
          askAssistant(
            // Every flaw counts as served, so none can be planted.
            { sessionId: "solve", project, part, edits, history, message, servedFlaws: project.flaws.map((f) => f.id), finishedParts: [] },
            {
              signal: AbortSignal.timeout(90_000),
              onDelta: async () => undefined,
              onFlawServed: async () => {
                throw new Error("a flaw was planted");
              },
            }
          ),
        async (usage) => {
          spent += usage.costUsd;
          calls += usage.calls;
        }
      );
      return reply;
    } catch (err) {
      if (attempt === 3 || !(err instanceof AIServiceError || (err as Error).name === "TimeoutError")) throw err;
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

/** One try at one part: what the hidden tests say about it. */
async function solve(project: RoundProject, part: string): Promise<{ solved: boolean; rounds: number; failed: string[] }> {
  const index = project.parts.findIndex((p) => p.id === part);
  const { title, brief } = project.parts[index];
  let edits = index ? referenceEdits(project, project.parts[index - 1].id) : [];
  const upToHere = project.parts.slice(0, index + 1).map((p) => p.id);
  const history: ChatTurn[] = [];
  let message = `${title}: ${brief}\n\nPlease write the code for this. Follow the README, the comments and the docstrings exactly.`;
  let rounds = 0;
  while (rounds < ROUNDS) {
    rounds++;
    const reply = await ask(project, part, edits, history, message);
    edits = overlay(edits, filesInReply(reply, project));
    const run = await runProjectQueued(buildProjectRun(project, edits, "visible", { parts: upToHere }));
    const failing = run.tests.filter((t) => !t.passed);
    if (!failing.length) break;
    history.push({ role: "user", content: message }, { role: "assistant", content: reply });
    const shown = failing.slice(0, 4).map((t) => `${t.name}\n${(t.error ?? "").slice(-900)}`);
    message = `I pasted that in and ran the tests. These fail:\n\n${shown.join("\n\n")}\n\nPlease fix it and give me the whole file again.`;
  }
  const hidden = await runProjectQueued(buildProjectRun(project, edits, "hidden", { parts: [part] }));
  if (SHOW && !hidden.passed) console.log(solution(project, part).map((f) => `--- ${f.path}\n${edits.find((e) => e.path === f.path)?.content}`).join("\n"));
  return { solved: hidden.passed, rounds, failed: hidden.tests.filter((t) => !t.passed).map((t) => t.name) };
}

async function main() {
  const asked = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
  const projects = (asked.length ? asked : listProjects()).map((slug) => {
    const p = loadProject(slug);
    if (!p) throw new Error(`No project called ${slug}`);
    return p;
  });
  const partsOf = (p: RoundProject) => p.parts.filter(({ id }) => !ONLY || id === ONLY);
  const parts = projects.reduce((n, p) => n + partsOf(p).length, 0);
  console.log(`Estimate: ${parts} parts, ${TRIES} tries each, about $${(parts * TRIES * 1.3 * CALL_USD).toFixed(2)}; budget $${BUDGET}`);

  const probe = new Queue(QUEUE_NAME, { connection: { url: process.env.REDIS_URL } });
  const cap = await probe.getGlobalConcurrency();
  await probe.close();
  if (!cap) throw new Error("The backend hasn't set a queue cap. Is the stack running?");
  await startRunQueue({ concurrency: cap });
  const short: string[] = [];
  try {
    for (const project of projects) {
      for (const { id: part } of partsOf(project)) {
        const tries = await Promise.all(Array.from({ length: TRIES }, () => solve(project, part)));
        const solved = tries.filter((t) => t.solved).length;
        if (solved < NEEDED) short.push(`${project.slug} ${part}`);
        const missed = [...new Set(tries.flatMap((t) => t.failed))];
        const files = solution(project, part).map((f) => f.path).join(", ");
        const rounds = tries.map((t) => t.rounds).join(", ");
        console.log(`  ${solved >= NEEDED ? "PASS" : "FAIL"}  ${project.slug} ${part} (${files}): ${solved} of ${TRIES}, answers needed ${rounds}${missed.length ? ` -- missed ${JSON.stringify(missed)}` : ""}`);
      }
    }
    console.log(short.length ? `\nNot solved in ${NEEDED} of ${TRIES}: ${short.join(", ")}` : `\nEvery part was solved in at least ${NEEDED} of ${TRIES} tries`);
    if (short.length) process.exitCode = 1;
  } finally {
    console.log(`${calls} model calls, $${spent.toFixed(4)}`);
    await stopRunQueue();
  }
}

main().then(() => process.exit(), (err) => {
  console.error(err);
  process.exit(1);
});
