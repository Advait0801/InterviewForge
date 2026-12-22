import { checkEdits, flawEdits, overlay, type RoundProject } from "./ai-round-projects";
import { streamAssistantReply, type AssistantRequest, type TextStreamOptions } from "./ai.service";
import type { ProjectFile } from "./code-runner.client";
import { badRequest } from "./errors";
import {
  MAX_CHAT_HISTORY_CHARS,
  MAX_CHAT_HISTORY_MESSAGES,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_PROJECT_CHARS,
} from "./limits";
import { chooseFlaw } from "./planted-flaws";

/**
 * The chat assistant of the AI-assisted coding round (D-082). The caller owns the round: it
 * keeps the chat, the files and which flaws were served, and charges the spend with `withUsage`.
 */
export type ChatTurn = { role: "user" | "assistant"; content: string };

export type AssistantTurn = {
  sessionId: string;
  project: RoundProject;
  part: string;
  /** The candidate's files, as edits on top of the starter. */
  edits: ProjectFile[];
  /** The chat so far, oldest first. */
  history: ChatTurn[];
  message: string;
  servedFlaws: string[];
  finishedParts: string[];
};

export type AssistantReply = {
  reply: string;
  /** The planted flaw this reply carried. For the round's record only; never send it to the client. */
  servedFlaw: string | null;
};

/**
 * Stream one reply. Rejects like every ai-service call: an AIServiceError when generation
 * fails, the abort reason when the caller left. Nothing is returned for a partial reply.
 */
export async function askAssistant(turn: AssistantTurn, options: TextStreamOptions): Promise<AssistantReply> {
  const { request, flaw } = buildAssistantRequest(turn);
  return { reply: await streamAssistantReply(request, options), servedFlaw: flaw };
}

/**
 * What the ai-service is told: the files the candidate can see, the part's brief, the chat.
 * It never gets the hidden tests, the reference solution, a flaw's description or detector, or
 * that a flaw is planted; what it doesn't have it can't be talked into revealing. A flaw's
 * code goes as `prepared`: files to put in the reply word for word.
 */
export function buildAssistantRequest(turn: AssistantTurn): { request: AssistantRequest; flaw: string | null } {
  const { project, edits } = turn;
  const part = project.parts.find((p) => p.id === turn.part);
  if (!part) throw badRequest("Unknown part");
  if (!turn.message.trim()) throw badRequest("message is required");
  if (turn.message.length > MAX_CHAT_MESSAGE_CHARS) {
    throw badRequest(`message is longer than ${MAX_CHAT_MESSAGE_CHARS} characters`);
  }
  checkEdits(project, edits);
  const files = [...overlay(project.starter, edits), ...project.visibleTestFiles.filter((f) => f.content)];

  const flaw = chooseFlaw({
    sessionId: turn.sessionId,
    project,
    part: part.id,
    edits,
    message: turn.message,
    earlierMessages: turn.history.filter((t) => t.role === "user").map((t) => t.content),
    served: turn.servedFlaws,
    finishedParts: turn.finishedParts,
  });
  const prepared = flaw ? flawEdits(project, flaw.id) : [];
  if ([...files, ...prepared].reduce((n, f) => n + f.content.length, 0) > MAX_CHAT_PROJECT_CHARS) {
    throw badRequest(`The project is longer than ${MAX_CHAT_PROJECT_CHARS} characters, too long for the assistant to read`);
  }

  return {
    request: {
      part_title: part.title,
      part_brief: part.brief,
      files,
      history: recentHistory(turn.history),
      message: turn.message,
      prepared,
    },
    flaw: flaw?.id ?? null,
  };
}

/** The latest turns that fit, starting with something the candidate said. */
function recentHistory(history: ChatTurn[]): ChatTurn[] {
  let kept = history.slice(-MAX_CHAT_HISTORY_MESSAGES);
  let chars = kept.reduce((n, t) => n + t.content.length, 0);
  while (kept.length && (chars > MAX_CHAT_HISTORY_CHARS || kept[0].role !== "user")) {
    chars -= kept[0].content.length;
    kept = kept.slice(1);
  }
  return kept;
}
