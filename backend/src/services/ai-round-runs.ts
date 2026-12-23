import { CodeRunnerFailedError, CodeRunnerUnreachableError, type ProjectRunRequest, type ProjectRunResult } from "./code-runner.client";
import { DomainError } from "./errors";
import { RunQueueBusyError, RunQueueUnavailableError, runProjectQueued } from "./run-queue";

/** Run a project's tests; a runner or queue that's down or full is a retryable 503. */
export async function runTests(request: ProjectRunRequest): Promise<ProjectRunResult> {
  try {
    return await runProjectQueued(request);
  } catch (err) {
    if (err instanceof CodeRunnerUnreachableError || err instanceof RunQueueUnavailableError || err instanceof CodeRunnerFailedError) {
      throw new DomainError(503, "Running code is unavailable right now. Your files are saved; try again in a moment.", { retryable: true });
    }
    if (err instanceof RunQueueBusyError) {
      throw new DomainError(503, "Too many runs are waiting right now. Your files are saved; try again in a moment.", { retryable: true });
    }
    throw err;
  }
}

/**
 * Text as Postgres can store it: no NUL, and no half of a surrogate pair, which JSONB refuses.
 * Test output and model replies can hold either.
 */
export const storable = (text: string) => Buffer.from(text, "utf8").toString("utf8").replace(/\u0000/g, "\uFFFD");

/** At most `max` characters from the start, and never half of an emoji: the ai-service can't encode one. */
export function firstChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
