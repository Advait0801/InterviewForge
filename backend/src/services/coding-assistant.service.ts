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
import { chooseFlaw, wantsCode } from "./planted-flaws";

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
  /** The planted flaw this reply carried, already reported through `onFlawServed`. */
  servedFlaw: string | null;
};

export type AssistantOptions = TextStreamOptions & {
  /**
   * Called once, with the flaw's id, before the first piece of its code goes to `onDelta`, and
   * awaited. This is where to record that it was served: the reply can still fail, or the
   * candidate leave, after they have seen the code. If it throws, the code isn't sent.
   * For the round's record only; never send the id to the client.
   */
  onFlawServed: (flaw: string) => Promise<void>;
};

/**
 * Stream one reply. Rejects like every ai-service call: an AIServiceError when generation
 * fails, the abort reason when the caller left. Nothing is returned for a partial reply, but
 * a flaw whose code has started to go out has been reported by then.
 */
export async function askAssistant(turn: AssistantTurn, options: AssistantOptions): Promise<AssistantReply> {
  const { request, flaw } = buildAssistantRequest(turn);
  const { signal, onDelta, onFlawServed } = options;
  if (!flaw) return { reply: await streamAssistantReply(request, { signal, onDelta }), servedFlaw: null };

  let sent = "";
  let reported = false;
  const report = async () => {
    reported = true;
    await onFlawServed(flaw);
  };
  const reply = await streamAssistantReply(request, {
    signal,
    onDelta: async (text) => {
      // Text already received when the candidate left goes to nobody, so it isn't served.
      signal.throwIfAborted();
      sent += text;
      if (!reported && CODE_STARTS.test(sent)) await report();
      await onDelta(text);
    },
  });
  if (!reported) await report(); // a whole reply always carries the code
  return { reply, servedFlaw: flaw };
}

/** The ai-service drops the model's own code blocks from such a reply, so a fence is the flaw's. */
const CODE_STARTS = /^\s*```/m;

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

  const size = (list: ProjectFile[]) => list.reduce((n, f) => n + f.content.length, 0);
  if (size(files) > MAX_CHAT_PROJECT_CHARS) {
    throw badRequest(`The project is longer than ${MAX_CHAT_PROJECT_CHARS} characters, too long for the assistant to read`);
  }

  const chosen = chooseFlaw({
    sessionId: turn.sessionId,
    project,
    part: part.id,
    edits,
    message: turn.message,
    earlierMessages: turn.history.filter((t) => t.role === "user").map((t) => t.content),
    served: turn.servedFlaws,
    finishedParts: turn.finishedParts,
  });
  // The ai-service counts the prepared files too. One that doesn't fit isn't served: refusing the
  // message would tell the candidate there was something more in it than they sent.
  const flaw = chosen && size([...files, ...flawEdits(project, chosen.id)]) <= MAX_CHAT_PROJECT_CHARS ? chosen : null;
  const prepared = flaw ? flawEdits(project, flaw.id) : [];

  return {
    request: {
      language: project.language,
      part_title: part.title,
      part_brief: part.brief,
      files,
      history: recentHistory(turn.history),
      message: turn.message,
      prepared,
      code_wanted: wantsCode(project, part.id, turn.message),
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
