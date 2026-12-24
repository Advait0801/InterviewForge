import { loadHarnessFile } from "./harness-gen";
import {
  parseProjectReport,
  projectFilesInOrder,
  type ProjectLanguage,
  type ProjectRunRequest,
  type ProjectRunResult,
} from "./project-request";
import { buildContainerConfig, createTarBuffer, LANGUAGE_IMAGES, runSandbox } from "./runner";

export const PROJECT_TIMEOUT_MS = 15_000;
/** One slow or looping test fails alone instead of using up the whole run. */
export const TEST_TIMEOUT_S = 3;
/** Far more than MAX_PROJECT_TESTS results need; a flood past it is cut off. */
const MAX_REPORT_BYTES = 4 * 1024 * 1024;

/**
 * Everything goes under /opt, which root owns, rather than /home/runner, which the sandbox
 * user owns: there, running code could move the project aside and put its own tests in place.
 */
const PARENT = "/opt";
const ROOT = `${PARENT}/project`;
const HARNESS_DIR = `${PARENT}/harness`;

const HARNESSES: Record<ProjectLanguage, { file: string; command: string[] }> = {
  // -I: ignore the environment and don't put the working directory on the path.
  python3: { file: "python_project.py", command: ["python3", "-I", "-B"] },
  javascript: { file: "javascript_project.js", command: ["node"] },
};

export function projectSandboxConfig(language: ProjectLanguage) {
  const { file, command } = HARNESSES[language];
  return buildContainerConfig(LANGUAGE_IMAGES[language], [...command, `${HARNESS_DIR}/${file}`, `${HARNESS_DIR}/run.json`]);
}

/** Tar entries relative to PARENT. Directories are listed so they are root-owned, mode 0755. */
export function projectArchive(request: ProjectRunRequest): Array<{ name: string; content: string }> {
  const harness = HARNESSES[request.language].file;
  const files = projectFilesInOrder(request).map((f) => ({ name: `project/${f.path}`, content: f.content }));
  const dirs = new Set<string>(["project/", "harness/"]);
  for (const { name } of files) {
    const parts = name.split("/").slice(0, -1);
    parts.forEach((_, i) => dirs.add(`${parts.slice(0, i + 1).join("/")}/`));
  }
  return [
    ...[...dirs].sort().map((name) => ({ name, content: "" })),
    ...files,
    { name: `harness/${harness}`, content: loadHarnessFile(harness) },
    {
      name: "harness/run.json",
      content: JSON.stringify({ root: ROOT, tests: request.tests, detail: request.detail, testTimeoutS: TEST_TIMEOUT_S }),
    },
  ];
}

/** One sandbox for the whole project. The request must have passed validateProjectRequest. */
export async function runProject(request: ProjectRunRequest): Promise<ProjectRunResult> {
  const { output, timedOut } = await runSandbox(
    projectSandboxConfig(request.language),
    { tar: createTarBuffer(projectArchive(request)), path: PARENT },
    PROJECT_TIMEOUT_MS,
    MAX_REPORT_BYTES
  );
  return parseProjectReport(output, request, timedOut);
}
