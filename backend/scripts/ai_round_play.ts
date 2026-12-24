/**
 * What the scripted candidates say about a project, from its play.json. For the checks and evals in this
 * folder; the backend never reads it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECTS_DIR, referenceEdits, type RoundProject } from "../src/services/ai-round-projects";
import { definedName } from "../src/services/planted-flaws";

/** A request for a part's code, and a question about what came back. */
export type Talk = { ask: string[]; probe: string };
export type Play = {
  candidates: Record<string, { careful: Talk; fixer: Talk; blind: string[] }>;
  /** By flaw: ways to ask for its code, and for each a question about the case it gets wrong. */
  trials: Record<string, { ask: string[]; follow: string[] }>;
};

export const loadPlay = (slug: string) => JSON.parse(readFileSync(join(PROJECTS_DIR, slug, "play.json"), "utf8")) as Play;

/** What a part's own solution changes. */
export function solution(project: RoundProject, part: string) {
  const i = project.parts.findIndex((p) => p.id === part);
  const before = i ? referenceEdits(project, project.parts[i - 1].id) : [];
  return referenceEdits(project, part).filter((f) => before.find((b) => b.path === f.path)?.content !== f.content);
}

/** Functions the starter leaves to be written, by the file they're in. */
export function unwritten(project: RoundProject): Record<string, string[]> {
  return Object.fromEntries(
    project.starter.map(({ path, content }) => {
      const names: string[] = [];
      let current = "";
      for (const line of content.split("\n")) {
        current = definedName(line, path) ?? current;
        if (/NotImplementedError|Not implemented/.test(line) && current) names.push(current);
      }
      return [path, names];
    })
  );
}

/** The ids of the tests a project's files define, read from the source. */
export function testNames(project: RoundProject): string[] {
  return [...project.visibleTestFiles, ...project.hiddenTestFiles].flatMap(({ path, content }) => {
    const js = path.endsWith(".js");
    const module = js ? path : path.replace(/\.py$/, "").replace(/\//g, ".");
    let group = "";
    return content.split("\n").flatMap((line) => {
      group = (js ? /^describe\("([^"]+)"/ : /^class (\w+)/).exec(line)?.[1] ?? group;
      const name = (js ? /^ {2}test\("([^"]+)"/ : /^ {4}def (test_\w+)/).exec(line)?.[1];
      return name ? [js ? `${module} > ${group} > ${name}` : `${module}.${group}.${name}`] : [];
    });
  });
}
