/**
 * Size bounds on what users send. Text bound for the ai-service ends up in a model prompt,
 * where its size is paid for on every call of the turn, so it is bounded here, at the edge,
 * rather than by the request body limit (8 MB, sized for résumé PDFs).
 */

/** Source code: a submission, or the peer editor's shared state. */
export const MAX_CODE_CHARS = 50_000;

/** A multi-file project's changed files together; the code-runner takes 1 MiB, ours and the tests included. */
export const MAX_PROJECT_EDIT_BYTES = 512 * 1024;

/** Free text a model reads: an answer, a draft, an explanation, a design prompt. */
export const MAX_TEXT_CHARS = 20_000;

/**
 * The coding round's chat (D-082). Every message carries the project and the recent
 * conversation, so these set what one reply can cost. ai-service/app/api/coding_assistant.py
 * refuses more; the values must match.
 */
export const MAX_CHAT_MESSAGE_CHARS = 8_000;
export const MAX_CHAT_HISTORY_MESSAGES = 20;
export const MAX_CHAT_HISTORY_CHARS = 40_000;
export const MAX_CHAT_PROJECT_CHARS = 80_000;

/** What the grading model reads of a finished round (D-083); ai-service/app/api/coding_round.py takes a little more. */
export const MAX_GRADE_DIFF_CHARS = 40_000;
export const MAX_GRADE_CHAT_CHARS = 30_000;

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === "string" && (DIFFICULTIES as readonly string[]).includes(value);
}

/** A string over `max` characters; anything that isn't a string is the caller's to check. */
export function isTooLong(value: unknown, max = MAX_TEXT_CHARS): boolean {
  return typeof value === "string" && value.length > max;
}
