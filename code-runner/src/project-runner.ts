import { loadHarnessFile } from "./harness-gen";
import {
  parseProjectReport,
  projectFilesInOrder,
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

export function projectSandboxConfig() {
  // -I: ignore the environment and don't put the working directory on the path.
  return buildContainerConfig(LANGUAGE_IMAGES.python3, [
    "python3", "-I", "-B", `${HARNESS_DIR}/python_project.py`, `${HARNESS_DIR}/run.json`,
  ]);
}

/** Tar entries relative to PARENT. Directories are listed so they are root-owned, mode 0755. */
export function projectArchive(request: ProjectRunRequest): Array<{ name: string; content: string }> {
  const files = projectFilesInOrder(request).map((f) => ({ name: `project/${f.path}`, content: f.content }));
  const dirs = new Set<string>(["project/", "harness/"]);
  for (const { name } of files) {
    const parts = name.split("/").slice(0, -1);
    parts.forEach((_, i) => dirs.add(`${parts.slice(0, i + 1).join("/")}/`));
  }
  return [
    ...[...dirs].sort().map((name) => ({ name, content: "" })),
    ...files,
    { name: "harness/python_project.py", content: loadHarnessFile("python_project.py") },
    {
      name: "harness/run.json",
      content: JSON.stringify({ root: ROOT, tests: request.tests, detail: request.detail, testTimeoutS: TEST_TIMEOUT_S }),
    },
  ];
}

/** One sandbox for the whole project. The request must have passed validateProjectRequest. */
export async function runProject(request: ProjectRunRequest): Promise<ProjectRunResult> {
  const { output, timedOut } = await runSandbox(
    projectSandboxConfig(),
    { tar: createTarBuffer(projectArchive(request)), path: PARENT },
    PROJECT_TIMEOUT_MS,
    MAX_REPORT_BYTES
  );
  return parseProjectReport(output, request, timedOut);
}
