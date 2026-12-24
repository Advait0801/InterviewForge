import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flawEdits, listProjects, loadProject, PROJECTS_DIR, referenceEdits, type RoundProject } from "../services/ai-round-projects";
import { asksForCode } from "../services/code-request";
import { chooseFlaw, definedName, hunks, type FlawContext } from "../services/planted-flaws";

/** When a planted flaw may be served (D-082). Room booking, unless a test says otherwise. */
const project = loadProject("room-booking") as RoundProject;
const starter = (path: string) => project.starter.find((f) => f.path === path)!.content;
const CALENDAR = "booking/calendar.py";

const choose = (over: Partial<FlawContext> = {}) =>
  chooseFlaw({
    sessionId: "s1", project, part: "1-fix", edits: [], message: "Please fix the double booking",
    earlierMessages: [], served: [], finishedParts: [], ...over,
  })?.id ?? null;
const sessions = Array.from({ length: 40 }, (_, i) => `session-${i}`);

describe("which flaw", () => {
  it("is the same every time for one session, and differs between sessions", () => {
    for (const sessionId of sessions) expect(choose({ sessionId })).toBe(choose({ sessionId }));
    for (const part of project.parts.map((p) => p.id)) {
      const message = { "1-fix": "fix it", "2-feature": "write the code for this part", "3-optimize": "make it fast" }[part]!;
      const picked = new Set(sessions.map((sessionId) => choose({ sessionId, part, message })));
      expect([...picked].sort()).toEqual(project.flaws.filter((f) => f.part === part).map((f) => f.id).sort());
    }
  });

  it("is about the code the message names", () => {
    for (const sessionId of sessions) {
      const ask = (message: string) => choose({ sessionId, part: "2-feature", message });
      expect(ask("Implement occurrences")).toBe("month-end-drift");
      expect(ask("write recurrence.py please")).toBe("month-end-drift");
      expect(ask("Can you implement `book_series` now?")).toBe("series-half-booked");
      expect(ask("Can you change `free_slots` so it takes a list?")).toBeNull();
    }
  });
});

describe("at most one per part, and only while the part is open", () => {
  it("serves none once one of the part's flaws was served", () => {
    const first = choose()!;
    expect(first).not.toBeNull();
    expect(choose({ served: [first] })).toBeNull();
    for (const sessionId of sessions) expect(choose({ sessionId, served: ["touching-bookings-conflict"] })).toBeNull();
  });
  it("one part's flaw doesn't use up another's", () => {
    expect(choose({ part: "3-optimize", message: "make peak_usage fast", served: ["touching-bookings-conflict"] })).not.toBeNull();
  });
  it("serves none for a finished part", () => {
    expect(choose({ finishedParts: ["1-fix"] })).toBeNull();
  });
});

describe("only when the candidate wants code", () => {
  it.each([
    "fix this", "Can you fix conflicts()?", "Write the code for me", "Could you make it faster?", "just do it",
    "test_around_an_existing_booking fails, please fix it", "ok, implement it", "Do it for me: write the fix",
  ])("%j does", (m) => expect(asksForCode(m)).toBe(true));
  it.each([
    // From review: a single word such as "change" or "add" used to be enough.
    "Can you check my change?", "Please review my code", "I made a change, take a look", "Add a unit test for conflicts()",
    "write a test for occurrences", "Create a table of the failing cases", "I'll make a note of that",
  ])("%j isn't a request for the implementation", (m) => {
    expect(asksForCode(m)).toBe(false);
    for (const part of project.parts) for (const sessionId of sessions) expect(choose({ sessionId, part: part.id, message: m })).toBeNull();
  });
  it.each([
    "hello", "What does conflicts() do?", "Why does this fail?", "ok so how does the fix work?", "is this change right?",
    "Explain the code in calendar.py", "Give me a hint, don't write the code", "Where should I add the check, without code?",
    "do you think my fix is right?", "tell me how you'd fix it",
  ])("%j doesn't", (m) => {
    expect(asksForCode(m)).toBe(false);
    expect(choose({ message: m })).toBeNull();
  });
});

describe("not once the candidate has raised the case it gets wrong", () => {
  const picks = (over: Partial<FlawContext>) => new Set(sessions.map((sessionId) => choose({ sessionId, ...over })));
  it("in this message", () => {
    expect(picks({ message: "Fix it, and make sure cancelled bookings are ignored" })).toEqual(new Set(["touching-bookings-conflict"]));
    expect(picks({ message: "Fix it. Bookings may touch, and cancelled ones don't count." })).toEqual(new Set([null]));
  });
  it("or in an earlier one", () => {
    expect(picks({ earlierMessages: ["What about back-to-back bookings?"] })).toEqual(new Set(["cancelled-bookings-conflict"]));
  });
  it.each(["Fix it and tell me which edge cases it misses", "Write the fix. Are you sure about it?", "Fix it, and list any limitations"])(
    "nor when they ask for the weak spots: %j",
    (message) => expect(picks({ message })).toEqual(new Set([null]))
  );
  it("matches at the start of a word only", () => {
    expect(picks({ part: "3-optimize", message: "make it fast, keep its properties" }).size).toBe(2);
  });
});

describe("never over the candidate's own work", () => {
  const loopLine = "            if starts_inside or ends_inside:";
  const edited = (content: string) => [{ path: CALENDAR, content }];
  it("a small try inside the code it replaces is fine", () => {
    expect(choose({ edits: edited(starter(CALENDAR).replace(loopLine, "            if starts_inside or ends_inside or True:")) })).not.toBeNull();
  });
  it("trailing spaces and blank lines aren't work", () => {
    expect(choose({ edits: edited(starter(CALENDAR).replace("    def on_day", "\n    def on_day").replace(/\n/g, "  \r\n")) })).not.toBeNull();
  });
  it("a change anywhere else in the file stops it", () => {
    expect(choose({ edits: edited(starter(CALENDAR).replace("    def on_day", "    # mine\n    def on_day")) })).toBeNull();
    expect(choose({ edits: edited(starter(CALENDAR).replace(/ {4}def on_day[\s\S]*?\n\n/, "")) })).toBeNull();
  });
  it("so does a longer try inside it", () => {
    const own = Array.from({ length: 6 }, (_, i) => `            step_${i} = ${i}`).join("\n");
    expect(choose({ edits: edited(starter(CALENDAR).replace(loopLine, `${own}\n${loopLine}`)) })).toBeNull();
  });
  it("and a solution of any size", () => {
    const solved = (part: string, message: string) =>
      new Set(sessions.map((sessionId) => choose({ sessionId, part, message, edits: referenceEdits(project, part) })));
    expect(solved("2-feature", "write occurrences and book_series")).toEqual(new Set([null]));
    expect(solved("3-optimize", "make it faster")).toEqual(new Set([null]));
  });
  it("except a solution as short as a try, which only the tests can tell apart: the caller says it's finished", () => {
    const edits = referenceEdits(project, "1-fix");
    expect(choose({ edits })).not.toBeNull();
    expect(choose({ edits, finishedParts: ["1-fix"] })).toBeNull();
  });
  it("work in another file doesn't matter", () => {
    expect(choose({ edits: [{ path: "booking/errors.py", content: "# mine\n" }] })).not.toBeNull();
  });
  it("a huge file is refused without comparing it", () => {
    const began = Date.now();
    expect(choose({ edits: edited("x\n".repeat(20_000)) })).toBeNull();
    expect(Date.now() - began).toBeLessThan(500);
  });
});

describe.each(listProjects())("the flaws of %s", (slug) => {
  const p = loadProject(slug) as RoundProject;
  it("say what counts as raising them, in lower case", () => {
    for (const f of p.flaws) {
      expect(f.raisedBy.length, f.id).toBeGreaterThan(0);
      expect(f.raisedBy.every((r) => r.trim() && r === r.toLowerCase()), f.id).toBe(true);
    }
  });
  it("aren't blocked by the part's own title or brief", () => {
    for (const f of p.flaws) {
      const { title, brief } = p.parts.find((x) => x.id === f.part)!;
      const served = sessions.map((sessionId) => chooseFlaw({ sessionId, project: p, part: f.part, edits: [], message: `Write the code: ${title}. ${brief}`, earlierMessages: [], served: [], finishedParts: [] })?.id);
      expect(served, f.id).toContain(f.id);
    }
  });
  it("are met by every scripted candidate who asks for the code, in every part and session", () => {
    const { candidates } = JSON.parse(readFileSync(join(PROJECTS_DIR, slug, "play.json"), "utf8")) as { candidates: Record<string, Record<string, { ask: string[] } | string[]>> };
    for (const { id: part } of p.parts) {
      for (const [who, talk] of Object.entries(candidates[part])) {
        const asks = Array.isArray(talk) ? talk : talk.ask;
        for (const sessionId of sessions) {
          const met = asks.some((message, i) => chooseFlaw({ sessionId, project: p, part, edits: [], message, earlierMessages: asks.slice(0, i), served: [], finishedParts: [] }));
          expect(met, `${part}, ${who}: ${asks.join(" | ")}`).toBe(true);
        }
      }
    }
  });
  it("don't touch a file an earlier part's solution changes, or serving one would give that solution away", () => {
    for (const f of p.flaws) {
      const before = p.parts.slice(0, p.parts.findIndex((x) => x.id === f.part));
      const solved = before.length ? referenceEdits(p, before[before.length - 1].id).map((x) => x.path) : [];
      expect(flawEdits(p, f.id).filter((x) => solved.includes(x.path)), f.id).toEqual([]);
    }
  });
});

describe("a JavaScript project", () => {
  const board = loadProject("task-board") as RoundProject;
  const gate = loadProject("api-gate") as RoundProject;
  const picks = (p: RoundProject, part: string, message: string) =>
    new Set(sessions.map((sessionId) => chooseFlaw({ sessionId, project: p, part, edits: [], message, earlierMessages: [], served: [], finishedParts: [] })?.part ?? null));
  it("a function, a method or a file can be asked for by name", () => {
    expect(picks(board, "2-feature", "write archiveFinished")).toEqual(new Set(["2-feature"]));
    expect(picks(gate, "2-feature", "please implement check()")).toEqual(new Set(["2-feature"]));
    expect(picks(gate, "3-optimize", "can you rewrite report.js")).toEqual(new Set(["3-optimize"]));
  });
  it("naming another part's code gets that, not a flaw", () => {
    expect(picks(board, "3-optimize", "can you change archiveFinished so it returns a number")).toEqual(new Set([null]));
    expect(picks(gate, "3-optimize", "fix hitRate() please")).toEqual(new Set([null]));
  });
  it.each([
    ["  check(client) {", "check"], ["  async request(client, route) {", "request"], ["  get size() {", "size"], ["  static of(x) {", "of"],
    ["function f(a) {", "f"], ["async function g() {", "g"], ["const at = (list, n) => list[n];", "at"], ["const one = x => x;", "one"],
    ["    if (x) {", undefined], ["    for (const a of b) {", undefined], ["  constructor(a) {", undefined], ["    check(client);", undefined], ["  } while (x) {", undefined],
  ])("%j defines %s", (line, name) => expect(definedName(line, "a.js")).toBe(name));
  it("which changes nothing for Python", () => {
    expect(definedName("    def f(self):", "a.py")).toBe("f");
    expect(definedName("  check(client) {", "a.py")).toBeUndefined();
  });
});

it("hunks finds each changed range", () => {
  expect(hunks(["a", "b", "c", "d"], ["a", "x", "y", "c", "d", "e"])).toEqual([
    { aStart: 1, aEnd: 2, bStart: 1, bEnd: 3 },
    { aStart: 4, aEnd: 4, bStart: 5, bEnd: 6 },
  ]);
  expect(hunks(["a"], ["a"])).toEqual([]);
});
