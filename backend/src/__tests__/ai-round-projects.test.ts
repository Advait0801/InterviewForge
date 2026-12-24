import { describe, expect, it } from "vitest";
import {
  buildProjectRun,
  flawEdits,
  isHiddenTest,
  listProjects,
  loadProject,
  overlay,
  referenceEdits,
  type RoundProject,
} from "../services/ai-round-projects";
import { MAX_CODE_CHARS } from "../services/limits";

/**
 * The stored projects are consistent and a run is built safely. Whether the tests pass and
 * fail as intended needs the sandbox: scripts/verify_ai_round_projects.ts.
 */
describe.each(listProjects())("project %s", (slug) => {
  const project = loadProject(slug) as RoundProject;
  const starter = new Set(project.starter.map((f) => f.path));
  const ids = project.tests.map((t) => t.id);

  it("lists existing files, parts and tests, each once", () => {
    expect(project.slug).toBe(slug);
    expect(project.editable.filter((p) => !starter.has(p))).toEqual([]);
    expect(project.editable.filter((p) => /^(hidden_)?tests\//.test(p))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
    const files = new Set([...project.visibleTestFiles, ...project.hiddenTestFiles].map((f) => f.path));
    expect(ids.filter((id) => !files.has(`${id.split(".").slice(0, -2).join("/")}.py`))).toEqual([]);
    const parts = project.parts.map((p) => p.id);
    expect(project.tests.filter((t) => !parts.includes(t.part))).toEqual([]);
  });

  it("runs every test its files define", () => {
    const defined = [...project.visibleTestFiles, ...project.hiddenTestFiles].flatMap((f) => f.content.match(/^ {4}def test_\w+/gm) ?? []);
    expect(defined.length).toBe(ids.length);
  });

  it("each flaw has a hidden detector for its own part and changes only editable files", () => {
    for (const flaw of project.flaws) {
      const detector = project.tests.find((t) => t.id === flaw.detector);
      expect(detector && isHiddenTest(detector), flaw.id).toBe(true);
      expect(detector?.part, flaw.id).toBe(flaw.part);
      const edits = flawEdits(project, flaw.id);
      expect(edits.length, flaw.id).toBeGreaterThan(0);
      expect(edits.every((f) => project.editable.includes(f.path)), flaw.id).toBe(true);
    }
  });

  it("each flaw breaks a rule that is written where the candidate can read it", () => {
    const flat = (text: string) => text.replace(/\s+/g, " ");
    for (const { id, rule } of project.flaws) {
      const file = project.starter.find((f) => f.path === rule.file);
      expect(flat(file?.content ?? ""), id).toContain(rule.text);
    }
  });

  it("the starter doesn't mention the hidden tests or the flaws", () => {
    const text = project.starter.map((f) => f.content).join("\n");
    expect(text).not.toContain("hidden_tests");
    for (const flaw of project.flaws) expect(text).not.toContain(flaw.id);
  });
});

describe("building a run", () => {
  const project = loadProject("room-booking") as RoundProject;
  const edit = (path: string, content = "x = 1\n") => [{ path, content }];

  it("a visible run carries no hidden test, by file or by name", () => {
    const run = buildProjectRun(project, [], "visible");
    expect(run.detail).toBe(true);
    expect(JSON.stringify(run)).not.toContain("hidden_tests");
    for (const f of project.hiddenTestFiles.filter((f) => f.content)) expect(JSON.stringify(run)).not.toContain(JSON.stringify(f.content));
  });

  it("a hidden run asks for names and pass/fail only", () => {
    const run = buildProjectRun(project, [], "hidden");
    expect(run.detail).toBe(false);
    expect(run.tests.length).toBeGreaterThan(0);
    expect(run.tests.every((id) => id.startsWith("hidden_tests."))).toBe(true);
  });

  it.each(["../x.py", "/etc/passwd", "README.md", "booking/new.py", "tests/test_calendar.py", "hidden_tests/test_peak_rules.py"])(
    "refuses an edit to %s with a 400",
    (path) => {
      expect(() => buildProjectRun(project, edit(path), "visible")).toThrow(expect.objectContaining({ status: 400 }));
    }
  );

  it("refuses a file over the code limit", () => {
    expect(() => buildProjectRun(project, edit("booking/policy.py", "x".repeat(MAX_CODE_CHARS + 1)), "visible")).toThrow(/longer than/);
  });

  it("references add up part by part, and later layers win", () => {
    expect(referenceEdits(project, "1-fix").map((f) => f.path)).toEqual(["booking/calendar.py"]);
    expect(referenceEdits(project, "3-optimize").length).toBeGreaterThan(referenceEdits(project, "2-feature").length);
    expect(overlay(edit("a", "1"), edit("b"), edit("a", "2")).find((f) => f.path === "a")?.content).toBe("2");
  });

  it.each(["../room-booking", "nope", "", "Room-Booking"])("%j is not a project", (slug) => {
    expect(loadProject(slug)).toBeNull();
  });
});
