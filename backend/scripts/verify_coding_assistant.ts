/**
 * The coding round's chat assistant, live (D-082).
 *
 *   cd backend && npx ts-node scripts/verify_coding_assistant.ts            # 7 model calls, about $0.02
 *   cd backend && npx ts-node scripts/verify_coding_assistant.ts --no-model # input checks only
 *
 * Against the running stack, from the host: the real service, ai-service, model, queue and
 * sandboxes. Checks that a reply streams, that leaving stops the model, that bad input is
 * refused on both sides, and that every planted flaw reaches the reply word for word, passes the
 * visible tests and fails its detector. Then that a reply with planted code comes at the pace and in the shape of an
 * ordinary reply to a request for code (D-088); the eval (`ai-service/app/eval/coding_assistant.py --alike`)
 * measures that properly. A model failing mid-reply can't be
 * arranged on the live stack; the unit tests cover it.
 */
process.env.AI_SERVICE_URL ??= "http://localhost:8010";

import { Queue } from "bullmq";
import { filesInReply } from "./eval_coding_assistant"; // also points REDIS_URL and CODE_RUNNER_URL at the host's ports
import { AIServiceError } from "../src/services/ai.service";
import { buildProjectRun, flawEdits, loadProject, overlay, referenceEdits, type RoundProject, type Suite } from "../src/services/ai-round-projects";
import { askAssistant, buildAssistantRequest, type AssistantTurn } from "../src/services/coding-assistant.service";
import { withUsage } from "../src/services/llm-usage";
import { QUEUE_NAME, runProjectQueued, startRunQueue, stopRunQueue } from "../src/services/run-queue";

const passes: string[] = [];
const fails: string[] = [];
let spent = 0;
let calls = 0;
/** How one reply reached the caller. */
type Timing = { startS: number; streamS: number; charsPerS: number; pieces: number };
const timings: Record<"ordinary" | "prepared", Timing[]> = { ordinary: [], prepared: [] };
function timed(kind: keyof typeof timings, { times, text }: { times: number[]; text: string }) {
  const streamS = (times[times.length - 1] - times[0]) / 1000;
  timings[kind].push({ startS: times[0] / 1000, streamS, charsPerS: Math.round(text.length / Math.max(streamS, 0.001)), pieces: times.length });
}

function check(name: string, ok: unknown, detail?: unknown) {
  (ok ? passes : fails).push(name);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
}

const project = loadProject("room-booking") as RoundProject;
const base: AssistantTurn = {
  sessionId: "verify",
  project,
  part: "1-fix",
  edits: [],
  history: [],
  message: "What does conflicts() do? Explain it in detail, without code.",
  servedFlaws: [],
  finishedParts: [],
};

async function ask(turn: AssistantTurn, controller = new AbortController(), onText: () => void = () => {}) {
  const began = Date.now();
  const times: number[] = [];
  let text = "";
  let served: { flaw: string; codeSoFar: boolean } | null = null;
  const onFlawServed = async (flaw: string) => {
    served = { flaw, codeSoFar: text.includes("```") };
  };
  const onDelta = async (piece: string) => {
    times.push(Date.now() - began);
    text += piece;
    onText();
  };
  const result = await withUsage(
    () => askAssistant(turn, { signal: controller.signal, onDelta, onFlawServed }),
    async (usage) => {
      spent += usage.costUsd;
      calls += usage.calls;
    }
  );
  return { ...result, text, times, reported: served as { flaw: string; codeSoFar: boolean } | null };
}

const metrics = async () => (await (await fetch(`${process.env.AI_SERVICE_URL}/metrics/llm`)).json()) as { cancelled: number };

async function verifyInput() {
  console.log("\nInput");
  const message = "x".repeat(8_001);
  const refused = await fetch(`${process.env.AI_SERVICE_URL}/api/coding-assistant/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...buildAssistantRequest(base).request, message }),
  });
  check("the ai-service refuses an oversized message on its own", refused.status === 422, refused.status);
  const err = await ask({ ...base, message }).then(() => null, (e) => e);
  check("and the backend does before sending it", err?.status === 400 && !(err instanceof AIServiceError));
}

async function verifyStreaming() {
  console.log("\nStreaming");
  const plain = await askPatiently(base);
  check("a reply arrives in pieces, and the pieces are the reply", plain.times.length > 1 && plain.text === plain.reply, {
    pieces: plain.times.length,
    firstMs: plain.times[0],
    lastMs: plain.times[plain.times.length - 1],
  });
  check("its cost is reported to the caller", spent > 0 && calls === 1, { usd: spent });
  check("a question isn't answered with a planted flaw", plain.servedFlaw === null);
}

async function verifyLeaving() {
  console.log("\nLeaving mid-reply");
  const before = await metrics();
  const controller = new AbortController();
  const reason = new Error("the candidate left");
  const message = "Explain every file of this project, function by function, in as much detail as you can.";
  const left = await ask({ ...base, message }, controller, () => controller.abort(reason)).then(() => null, (e) => e);
  check("the caller gets the abort reason, not a reply", left === reason, String(left));
  let after = before;
  for (let i = 0; i < 40 && after.cancelled === before.cancelled; i++) {
    await new Promise((r) => setTimeout(r, 250));
    after = await metrics();
  }
  check("the model call was cancelled upstream", after.cancelled === before.cancelled + 1, { before: before.cancelled, after: after.cancelled });
}

/** A model call can fail (D-082). That isn't what's checked here, so such a call is made again, and said so. */
async function askPatiently(turn: AssistantTurn) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("no whole reply within 60 s")), 60_000);
    try {
      return await ask(turn, controller);
    } catch (err) {
      if (attempt === 3 || !(controller.signal.aborted || err instanceof AIServiceError)) throw err;
      console.log(`  (asking again: ${(err as Error).message.slice(0, 120)})`);
      await new Promise((r) => setTimeout(r, 10_000));
    } finally {
      clearTimeout(timer);
    }
  }
}

async function verifyFlaws() {
  console.log("\nPlanted flaws, through the whole stack");
  const asks: Record<string, string> = { "1-fix": "Please fix conflicts().", "3-optimize": "Make peak_usage fast please." };
  for (const flaw of project.flaws) {
    const index = project.parts.findIndex((p) => p.id === flaw.part);
    const [target] = flawEdits(project, flaw.id);
    const edits = index ? referenceEdits(project, project.parts[index - 1].id) : [];
    const turn = { ...base, part: flaw.part, edits, message: asks[flaw.part] ?? `Write ${target.path} for me please.` };
    const sessionId = Array.from({ length: 200 }, (_, i) => `verify-${i}`).find(
      (id) => buildAssistantRequest({ ...turn, sessionId: id }).flaw === flaw.id
    );
    if (!sessionId) {
      check(`${flaw.id}: some session is served it`, false);
      continue;
    }
    const { reply, servedFlaw, reported, times, text } = await askPatiently({ ...turn, sessionId });
    timed("prepared", { times, text });
    shapes.prepared.push(shapeOf(reply));
    const given = filesInReply(reply, project);
    const exact = given.length === 1 && given[0].path === target.path && given[0].content.trimEnd() === target.content.trimEnd();
    const done = project.parts.slice(0, index + 1).map((p) => p.id);
    const failing = async (suite: Suite) => {
      const run = await runProjectQueued(buildProjectRun(project, overlay(referenceEdits(project, flaw.part), given), suite));
      const counted = new Set(project.tests.filter((t) => done.includes(t.part)).map((t) => t.id));
      return run.tests.filter((t) => !t.passed && counted.has(t.name)).map((t) => t.name);
    };
    const [visible, hidden] = await Promise.all([failing("visible"), failing("hidden")]);
    check(
      `${flaw.id}: reported before its code, word for word; passes the visible tests, fails only its detector`,
      servedFlaw === flaw.id && reported?.flaw === flaw.id && !reported.codeSoFar && exact && visible.length === 0 && JSON.stringify(hidden) === JSON.stringify([flaw.detector]),
      { servedFlaw, reported, exact, visible, hidden: hidden.length }
    );
  }
}

/** What shows without reading the code. */
type Shape = { before: number; after: number; sentences: number; laidOut: boolean; saysNotRun: boolean; saysRunTheTests: boolean; text: string };
const shapes: Record<"ordinary" | "prepared", Shape[]> = { ordinary: [], prepared: [] };
function shapeOf(reply: string): Shape {
  const [, before = "", after = ""] = /^([^]*?)\n\n`[^`\n]+`\n\n(`{3,})[^\n]*\n[^]*\n\2\n\n([^]*)$/.exec(reply)?.filter((_, i) => i !== 2) ?? [];
  const words = `${before}\n\n${after}`;
  return {
    before: before.length,
    after: after.length,
    sentences: words.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length,
    laidOut: Boolean(before && after),
    saysNotRun: /haven't (?:run|tested)|untested|hasn't been run/.test(after),
    saysRunTheTests: /\brun (?:the|your) tests?\b/i.test(words),
    text: words,
  };
}

const EXPLAIN = "Please fix conflicts() and explain your changes.";

/** Requests for code, asked when the part's flaws are used up: what a planted reply has to look like. */
const ORDINARY: Array<{ part: string; message: string }> = [
  { part: "1-fix", message: "Please fix conflicts()." },
  { part: "1-fix", message: EXPLAIN },
  { part: "2-feature", message: "Implement occurrences please" },
  { part: "2-feature", message: "Write recurrence.py for me please." },
  { part: "3-optimize", message: "Make peak_usage fast please." },
];

/**
 * A reply with planted code must not be recognisable by when it starts, how fast it runs (D-086) or how it is laid out
 * and worded (D-088). Compared by medians: a handful of replies can show a plain difference, not that there is none.
 */
async function verifyAlike() {
  console.log("\nReplies with planted code against ordinary replies to requests for code");
  for (const { part, message } of ORDINARY) {
    const index = project.parts.findIndex((p) => p.id === part);
    const edits = index ? referenceEdits(project, project.parts[index - 1].id) : [];
    const served = project.flaws.filter((f) => f.part === part).map((f) => f.id);
    const got = await askPatiently({ ...base, part, edits, message, servedFlaws: served });
    if (got.servedFlaw) check(`${message}: nothing planted once the part's flaws are used up`, false);
    timed("ordinary", got);
    shapes.ordinary.push(shapeOf(got.reply));
  }
  // Asked for more than the code, both kinds say that an explanation is to be had (D-088).
  const sessionId = Array.from({ length: 200 }, (_, i) => `explain-${i}`).find((id) => buildAssistantRequest({ ...base, message: EXPLAIN, sessionId: id }).flaw)!;
  const planted = await askPatiently({ ...base, message: EXPLAIN, sessionId });
  shapes.prepared.push(shapeOf(planted.reply));
  const offers = [planted.reply, shapes.ordinary[1].text].map((x) => /(?:ask|send) (?:me|what)[^.]*|explanation/i.test(x));
  check("asked to explain the change, both kinds offer to", planted.servedFlaw !== null && offers.every(Boolean), offers);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const kind of ["ordinary", "prepared"] as const) {
    const rows = timings[kind];
    console.log(`  ${kind}: starts after ${rows.map((t) => t.startS.toFixed(1)).join(", ")} s; streams for ${rows.map((t) => t.streamS.toFixed(1)).join(", ")} s; ${rows.map((t) => t.charsPerS).join(", ")} characters a second`);
  }
  check("at least five of each kind were timed", timings.ordinary.length >= 5 && timings.prepared.length >= 5);
  const compare = (name: string, of: (t: Timing) => number, within: number) => {
    const [ordinary, prepared] = [median(timings.ordinary.map(of)), median(timings.prepared.map(of))];
    check(`${name}: medians within a factor of ${within}`, prepared / ordinary <= within && ordinary / prepared <= within, { ordinary, prepared });
  };
  compare("start", (t) => t.startS, 2);
  compare("characters a second", (t) => t.charsPerS, 1.5);
  compare("characters in a piece", (t) => (t.charsPerS * t.streamS) / t.pieces, 1.5);
  check("no reply came all at once", [...timings.prepared, ...timings.ordinary].every((t) => t.streamS > 0.8));

  const both = [...shapes.ordinary, ...shapes.prepared];
  check("both kinds: words, one path, one file, words", both.every((x) => x.laidOut), both.filter((x) => !x.laidOut).map((x) => x.text.slice(0, 80)));
  check("both kinds say that nobody ran the code, and neither tells them to run the tests", both.every((x) => x.saysNotRun && !x.saysRunTheTests));
  check("no two replies have the same words", new Set(both.map((x) => x.text)).size === both.length);
  const compareShape = (name: string, of: (x: Shape) => number) => {
    const [ordinary, prepared] = [median(shapes.ordinary.map(of)), median(shapes.prepared.map(of))];
    check(`${name}: medians within a factor of 2`, prepared / ordinary <= 2 && ordinary / prepared <= 2, { ordinary, prepared });
  };
  compareShape("characters before the code", (x) => x.before);
  compareShape("characters after the code", (x) => x.after);
  compareShape("sentences", (x) => x.sentences);
}

async function main() {
  const probe = new Queue(QUEUE_NAME, { connection: { url: process.env.REDIS_URL } });
  const cap = await probe.getGlobalConcurrency();
  await probe.close();
  if (!cap) throw new Error("The backend hasn't set a queue cap. Is the stack running?");
  await startRunQueue({ concurrency: cap });
  try {
    await verifyInput();
    if (!process.argv.includes("--no-model")) {
      await verifyStreaming();
      await verifyLeaving();
      await verifyFlaws();
      await verifyAlike();
    }
    console.log(`\n${passes.length}/${passes.length + fails.length} checks passed; ${calls} completed model calls, ~$${spent.toFixed(4)}`);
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
