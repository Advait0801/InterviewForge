import { Router, type Response } from "express";
import { AuthRequest, requireAuth } from "../middleware/auth.middleware";
import { llmLimiter } from "../middleware/rate-limit.middleware";
import * as rounds from "../services/ai-rounds.service";
import { DomainError } from "../services/errors";
import { MAX_CHAT_MESSAGE_CHARS } from "../services/limits";
import { UUID_REGEX, getSingleParam, sendDomainError, sendInternalError } from "./http";
import { openEventStream } from "./sse";

/** The AI-assisted coding round (D-083). */
const router = Router();

function fail(res: Response, label: string, err: unknown) {
  if (err instanceof DomainError) return sendDomainError(res, err);
  return sendInternalError(res, label, err);
}

/** The round id, or null after answering 400. */
function roundId(req: AuthRequest, res: Response): string | null {
  const id = getSingleParam(req.params.id);
  if (id && UUID_REGEX.test(id)) return id;
  res.status(400).json({ error: "Invalid round id" });
  return null;
}

const bodyOf = (req: AuthRequest) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

router.get("/projects", requireAuth, (_req, res) => {
  try {
    return res.json(rounds.listProjectsForUser());
  } catch (err) {
    return fail(res, "List round projects error", err);
  }
});

router.get("/", requireAuth, async (req: AuthRequest, res) => {
  try {
    return res.json(await rounds.listRounds(req.user!.id));
  } catch (err) {
    return fail(res, "List rounds error", err);
  }
});

router.post("/", requireAuth, async (req: AuthRequest, res) => {
  const { project } = bodyOf(req);
  if (typeof project !== "string" || !project) return res.status(400).json({ error: "project is required" });
  try {
    return res.status(201).json(await rounds.startRound(req.user!.id, project));
  } catch (err) {
    return fail(res, "Start round error", err);
  }
});

router.get("/:id", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.json(await rounds.getRound(id, req.user!.id));
  } catch (err) {
    return fail(res, "Get round error", err);
  }
});

const MAX_FILES_PER_SAVE = 60;
type FileBody = { path: string; content: string };
const isFile = (f: unknown): f is FileBody =>
  !!f && typeof f === "object" && typeof (f as FileBody).path === "string" && typeof (f as FileBody).content === "string";

router.put("/:id/files", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  const { baseRevision, files } = bodyOf(req);
  if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
    return res.status(400).json({ error: "baseRevision must be the revision you last loaded or saved" });
  }
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_SAVE || !files.every(isFile)) {
    return res.status(400).json({ error: "files must be a list of { path, content }" });
  }
  try {
    const edits = files.map(({ path, content }) => ({ path, content }));
    return res.json(await rounds.saveFiles(id, req.user!.id, baseRevision, edits));
  } catch (err) {
    return fail(res, "Save round files error", err);
  }
});

router.post("/:id/runs", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.status(201).json(await rounds.runVisibleTests(id, req.user!.id));
  } catch (err) {
    return fail(res, "Round test run error", err);
  }
});

/**
 * One message to the assistant, answered as an event stream (D-065): `delta`s, then `done` with
 * both stored messages, or `error`. Input errors, a second message at once, the end of the round
 * and the spend cap are ordinary JSON errors before the stream opens.
 */
router.post("/:id/chat/stream", requireAuth, llmLimiter, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  const { message } = bodyOf(req);
  if (typeof message !== "string" || !message.trim()) return res.status(400).json({ error: "message is required" });
  if (message.length > MAX_CHAT_MESSAGE_CHARS) {
    return res.status(400).json({ error: `message must be at most ${MAX_CHAT_MESSAGE_CHARS} characters` });
  }
  let turn: rounds.ChatTurnClaim;
  try {
    turn = await rounds.openChat(id, req.user!.id, message);
  } catch (err) {
    return fail(res, "Round chat error", err);
  }

  const stream = openEventStream(req, res);
  try {
    await stream.send({ type: "done", result: await rounds.answerChat(turn, stream.turn) });
  } catch (err) {
    await stream.fail("Round chat stream error", err);
  } finally {
    stream.end();
  }
});

router.post("/:id/next-part", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  const { from } = bodyOf(req);
  if (typeof from !== "string" || !from) return res.status(400).json({ error: "from must be the part you're leaving" });
  try {
    return res.json(await rounds.nextPart(id, req.user!.id, from));
  } catch (err) {
    return fail(res, "Next round part error", err);
  }
});

router.post("/:id/finish", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.json(await rounds.finishRound(id, req.user!.id));
  } catch (err) {
    return fail(res, "Finish round error", err);
  }
});

router.get("/:id/report", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.json(await rounds.getReport(id, req.user!.id));
  } catch (err) {
    return fail(res, "Round report error", err);
  }
});

router.post("/:id/report/retry", requireAuth, llmLimiter, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.json(await rounds.retryGrading(id, req.user!.id));
  } catch (err) {
    return fail(res, "Retry round grading error", err);
  }
});

router.get("/:id/replay", requireAuth, async (req: AuthRequest, res) => {
  const id = roundId(req, res);
  if (!id) return;
  try {
    return res.json(await rounds.getReplay(id, req.user!.id));
  } catch (err) {
    return fail(res, "Round replay error", err);
  }
});

export default router;
