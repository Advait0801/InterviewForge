import { query, type Queryable } from "../db";

/**
 * The AI-assisted coding round's tables (migration 022). Time is always the database's:
 * `past_end` is the round's end, `past_grace` the end plus the grace a late save gets.
 */
export type FinishReason = "finished" | "time_up";
export type ScoringStage = "code" | "model" | "model_failed" | "done";

export type RoundRow = {
  id: string;
  user_id: string;
  project_slug: string;
  status: "active" | "finished";
  current_part: string;
  revision: number;
  started_at: Date | string;
  ends_at: Date | string;
  finished_at: Date | string | null;
  finish_reason: FinishReason | null;
  chat_busy: boolean;
  chat_attempts: number;
  llm_cost_usd: number;
  scoring: ScoringStage | null;
  score_attempts: number;
  model_attempts: number;
  code_facts: unknown;
  grades: unknown;
  report: unknown;
  score: number | null;
  remaining_ms: number;
  past_end: boolean;
  past_grace: boolean;
};

export type FileRow = { path: string; content: string };
export type MessageRow = { id: string; part: string; role: "user" | "assistant"; content: string; created_at: Date | string };
export type FlawRow = {
  part: string;
  flaw_id: string;
  served_at: Date | string;
  had_before: boolean;
  adopted_at: Date | string | null;
  removed_at: Date | string | null;
};
export type RunRow = {
  id: string;
  kind: "candidate" | "check";
  revision: number;
  file_hashes: Record<string, string>;
  stopped: "done" | "time_limit" | "crashed";
  results: Array<{ name: string; passed: boolean }>;
  detail: Array<{ error?: string; output?: string }> | null;
  created_at: Date | string;
};

const direct: Queryable = { query };

const roundColumns = (grace: string) => `id, user_id, project_slug, status, current_part, revision, started_at, ends_at,
       finished_at, finish_reason, (chat_claim IS NOT NULL AND chat_lease_until > clock_timestamp()) AS chat_busy,
       chat_attempts, llm_cost_usd::float8 AS llm_cost_usd, scoring, score_attempts, model_attempts,
       code_facts, grades, report, score,
       GREATEST(0, EXTRACT(EPOCH FROM ends_at - clock_timestamp()) * 1000)::float8 AS remaining_ms,
       ends_at <= clock_timestamp() AS past_end,
       ends_at + make_interval(secs => ${grace}) <= clock_timestamp() AS past_grace`;

/** Makes one user's starts take turns, on every instance, so two can't both pass the limit. */
export async function lockUser(db: Queryable, userId: string): Promise<void> {
  await db.query(`SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE`, [userId]);
}

/**
 * Seconds until the user may start another round, or null when they may now. Counts every round
 * started in the window, however it ended: with `limit` of them, the oldest of those has to age out.
 */
export async function startsAgainIn(db: Queryable, userId: string, limit: number, hours: number): Promise<number | null> {
  const result = await db.query<{ seconds: number }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM started_at + make_interval(hours => $3) - clock_timestamp()))::int AS seconds
       FROM ai_rounds
      WHERE user_id = $1 AND started_at > clock_timestamp() - make_interval(hours => $3)
      ORDER BY started_at DESC OFFSET $2 LIMIT 1`,
    [userId, limit - 1, hours]
  );
  return result.rows.length ? Math.max(1, result.rows[0].seconds) : null;
}

/** False when the user already has an active round (the partial unique index decides races). */
export async function insertRound(
  db: Queryable,
  r: { id: string; userId: string; slug: string; part: string; minutes: number }
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO ai_rounds (id, user_id, project_slug, current_part, ends_at)
       VALUES ($1, $2, $3, $4, NOW() + make_interval(mins => $5))
     ON CONFLICT (user_id) WHERE status = 'active' DO NOTHING RETURNING id`,
    [r.id, r.userId, r.slug, r.part, r.minutes]
  );
  return result.rows.length > 0;
}

export async function insertPart(db: Queryable, roundId: string, part: string): Promise<void> {
  await db.query(`INSERT INTO ai_round_parts (round_id, part) VALUES ($1, $2)`, [roundId, part]);
}

export async function findActiveId(userId: string, db: Queryable = direct): Promise<string | null> {
  const result = await db.query<{ id: string }>(`SELECT id FROM ai_rounds WHERE user_id = $1 AND status = 'active'`, [userId]);
  return result.rows[0]?.id ?? null;
}

/** Only ever the owner's: anyone else gets nothing. */
export async function findOwnRound(id: string, userId: string, graceSeconds: number): Promise<RoundRow | null> {
  const result = await query<RoundRow>(`SELECT ${roundColumns("$3")} FROM ai_rounds WHERE id = $1 AND user_id = $2`, [
    id,
    userId,
    graceSeconds,
  ]);
  return result.rows[0] ?? null;
}

export async function listRounds(userId: string, graceSeconds: number): Promise<RoundRow[]> {
  const result = await query<RoundRow>(
    `SELECT ${roundColumns("$2")} FROM ai_rounds WHERE user_id = $1 ORDER BY started_at DESC LIMIT 50`,
    [userId, graceSeconds]
  );
  return result.rows;
}

/** The round, locked until the transaction ends: saves, chat turns, part changes and finishing take turns. */
export async function lockRound(db: Queryable, id: string, graceSeconds: number): Promise<RoundRow | null> {
  const result = await db.query<RoundRow>(`SELECT ${roundColumns("$2")} FROM ai_rounds WHERE id = $1 FOR UPDATE`, [
    id,
    graceSeconds,
  ]);
  return result.rows[0] ?? null;
}

// ── files ───────────────────────────────────────────────────────────────────────────

export async function listFiles(id: string, db: Queryable = direct): Promise<FileRow[]> {
  const result = await db.query<FileRow>(`SELECT path, content FROM ai_round_files WHERE round_id = $1 ORDER BY path`, [id]);
  return result.rows;
}

export async function upsertFile(db: Queryable, id: string, file: FileRow): Promise<void> {
  await db.query(
    `INSERT INTO ai_round_files (round_id, path, content) VALUES ($1, $2, $3)
     ON CONFLICT (round_id, path) DO UPDATE SET content = EXCLUDED.content`,
    [id, file.path, file.content]
  );
}

export async function bumpRevision(db: Queryable, id: string): Promise<number> {
  const result = await db.query<{ revision: number }>(
    `UPDATE ai_rounds SET revision = revision + 1 WHERE id = $1 RETURNING revision`,
    [id]
  );
  return result.rows[0].revision;
}

// ── parts ───────────────────────────────────────────────────────────────────────────

export async function setPart(db: Queryable, id: string, part: string): Promise<void> {
  await db.query(`UPDATE ai_rounds SET current_part = $2 WHERE id = $1`, [id, part]);
}

export async function listParts(id: string): Promise<Array<{ part: string; started_at: Date | string }>> {
  const result = await query<{ part: string; started_at: Date | string }>(
    `SELECT part, started_at FROM ai_round_parts WHERE round_id = $1 ORDER BY started_at, part`,
    [id]
  );
  return result.rows;
}

// ── runs ────────────────────────────────────────────────────────────────────────────

export async function countRuns(id: string): Promise<number> {
  const result = await query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM ai_round_runs WHERE round_id = $1 AND kind = 'candidate'`,
    [id]
  );
  return result.rows[0]?.n ?? 0;
}

export async function insertRun(
  db: Queryable,
  id: string,
  run: Pick<RunRow, "kind" | "revision" | "file_hashes" | "stopped" | "results" | "detail">
): Promise<{ id: string; created_at: Date | string }> {
  const result = await db.query<{ id: string; created_at: Date | string }>(
    `INSERT INTO ai_round_runs (round_id, kind, revision, file_hashes, stopped, results, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
    [
      id,
      run.kind,
      run.revision,
      JSON.stringify(run.file_hashes),
      run.stopped,
      JSON.stringify(run.results),
      run.detail ? JSON.stringify(run.detail) : null,
    ]
  );
  return result.rows[0];
}

/** Output is kept for the latest run only; the rest of the record is a few bytes per test. */
export async function dropRunDetail(db: Queryable, id: string): Promise<void> {
  await db.query(`UPDATE ai_round_runs SET detail = NULL WHERE round_id = $1 AND detail IS NOT NULL`, [id]);
}

export async function listRuns(id: string): Promise<RunRow[]> {
  const result = await query<RunRow>(
    `SELECT id, kind, revision, file_hashes, stopped, results, detail, created_at
       FROM ai_round_runs WHERE round_id = $1 ORDER BY id`,
    [id]
  );
  return result.rows;
}

// ── chat ────────────────────────────────────────────────────────────────────────────

/** Take the round's one chat slot. False while another reply is being written, or after the end. */
export async function claimChat(id: string, claim: string, leaseSeconds: number): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds
        SET chat_claim = $2, chat_lease_until = clock_timestamp() + make_interval(secs => $3), chat_attempts = chat_attempts + 1
      WHERE id = $1 AND status = 'active' AND ends_at > clock_timestamp()
        AND (chat_claim IS NULL OR chat_lease_until <= clock_timestamp())
      RETURNING id`,
    [id, claim, leaseSeconds]
  );
  return result.rows.length > 0;
}

export async function renewChat(id: string, claim: string, leaseSeconds: number): Promise<void> {
  await query(
    `UPDATE ai_rounds SET chat_lease_until = clock_timestamp() + make_interval(secs => $3) WHERE id = $1 AND chat_claim = $2`,
    [id, claim, leaseSeconds]
  );
}

export async function releaseChat(id: string, claim: string): Promise<void> {
  await query(`UPDATE ai_rounds SET chat_claim = NULL, chat_lease_until = NULL WHERE id = $1 AND chat_claim = $2`, [id, claim]);
}

/** Inside a transaction that holds the round: is this still the reply being written? */
export async function holdsChat(db: Queryable, id: string, claim: string): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM ai_rounds WHERE id = $1 AND chat_claim = $2`, [id, claim]);
  return result.rows.length > 0;
}

export async function listMessages(id: string): Promise<MessageRow[]> {
  const result = await query<MessageRow>(
    `SELECT id, part, role, content, created_at FROM ai_round_messages WHERE round_id = $1 ORDER BY id`,
    [id]
  );
  return result.rows;
}

export async function insertMessage(
  db: Queryable,
  id: string,
  m: { part: string; role: "user" | "assistant"; content: string; at: Date }
): Promise<MessageRow> {
  const result = await db.query<MessageRow>(
    `INSERT INTO ai_round_messages (round_id, part, role, content, created_at) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, part, role, content, created_at`,
    [id, m.part, m.role, m.content, m.at]
  );
  return result.rows[0];
}

export async function addUsage(id: string, calls: number, costUsd: number): Promise<void> {
  await query(`UPDATE ai_rounds SET llm_calls = llm_calls + $2, llm_cost_usd = llm_cost_usd + $3 WHERE id = $1`, [
    id,
    calls,
    costUsd,
  ]);
}

// ── planted flaws ───────────────────────────────────────────────────────────────────

export async function listFlaws(id: string, db: Queryable = direct): Promise<FlawRow[]> {
  const result = await db.query<FlawRow>(
    `SELECT part, flaw_id, served_at, had_before, adopted_at, removed_at
       FROM ai_round_flaws WHERE round_id = $1 ORDER BY served_at`,
    [id]
  );
  return result.rows;
}

/** False if the part already has one. */
export async function insertFlaw(
  db: Queryable,
  id: string,
  f: { part: string; flawId: string; hadBefore: boolean }
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO ai_round_flaws (round_id, part, flaw_id, had_before) VALUES ($1, $2, $3, $4)
     ON CONFLICT (round_id, part) DO NOTHING RETURNING part`,
    [id, f.part, f.flawId, f.hadBefore]
  );
  return result.rows.length > 0;
}

/** The flaw's lines are in the files just saved, or are no longer there. */
export async function setFlawPresent(db: Queryable, id: string, part: string, present: boolean): Promise<void> {
  await db.query(
    present
      ? `UPDATE ai_round_flaws SET adopted_at = COALESCE(adopted_at, clock_timestamp()), removed_at = NULL
          WHERE round_id = $1 AND part = $2`
      : `UPDATE ai_round_flaws SET removed_at = COALESCE(removed_at, clock_timestamp())
          WHERE round_id = $1 AND part = $2 AND adopted_at IS NOT NULL`,
    [id, part]
  );
}

// ── finishing and scoring ───────────────────────────────────────────────────────────

/** active -> finished, once. Work saved in the grace period counts, but the round ended at ends_at. */
export async function finishRound(id: string): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds
        SET status = 'finished', scoring = 'code', finished_at = LEAST(NOW(), ends_at),
            finish_reason = CASE WHEN ends_at <= NOW() THEN 'time_up' ELSE 'finished' END,
            chat_claim = NULL, chat_lease_until = NULL
      WHERE id = $1 AND status = 'active' RETURNING id`,
    [id]
  );
  return result.rows.length > 0;
}

/** Finish every round whose time and grace are over (or just this user's). Idempotent across instances. */
export async function finishOverdue(graceSeconds: number, userId: string | null = null): Promise<string[]> {
  const result = await query<{ id: string }>(
    `UPDATE ai_rounds
        SET status = 'finished', scoring = 'code', finished_at = ends_at, finish_reason = 'time_up',
            chat_claim = NULL, chat_lease_until = NULL
      WHERE status = 'active' AND ends_at + make_interval(secs => $1) <= clock_timestamp()
        AND ($2::uuid IS NULL OR user_id = $2)
      RETURNING id`,
    [graceSeconds, userId]
  );
  return result.rows.map((r) => r.id);
}

export async function listUnscored(limit: number): Promise<string[]> {
  const result = await query<{ id: string }>(
    `SELECT id FROM ai_rounds
      WHERE scoring IN ('code', 'model') AND (score_lease_until IS NULL OR score_lease_until <= clock_timestamp())
      ORDER BY score_lease_until NULLS FIRST LIMIT $1`,
    [limit]
  );
  return result.rows.map((r) => r.id);
}

/** Take the scoring job, or null when it's done, held by someone else, or waiting to be retried. */
export async function claimScoring(
  id: string,
  claim: string,
  leaseSeconds: number,
  graceSeconds: number
): Promise<RoundRow | null> {
  const result = await query<RoundRow>(
    `UPDATE ai_rounds SET score_claim = $2, score_lease_until = clock_timestamp() + make_interval(secs => $3)
      WHERE id = $1 AND scoring IN ('code', 'model')
        AND (score_lease_until IS NULL OR score_lease_until <= clock_timestamp())
      RETURNING ${roundColumns("$4")}`,
    [id, claim, leaseSeconds, graceSeconds]
  );
  return result.rows[0] ?? null;
}

/** Keep the job a while longer. False when it lapsed and someone else has it: stop working. */
export async function renewScoring(id: string, claim: string, leaseSeconds: number): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds SET score_lease_until = clock_timestamp() + make_interval(secs => $3)
      WHERE id = $1 AND score_claim = $2 RETURNING id`,
    [id, claim, leaseSeconds]
  );
  return result.rows.length > 0;
}

/** Store what running the code showed. Only the claim's holder can. */
export async function saveCodeScore(
  id: string,
  claim: string,
  r: { facts: unknown; report: unknown; score: number | null; next: ScoringStage }
): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds SET code_facts = $3, report = $4, score = $5, scoring = $6
      WHERE id = $1 AND score_claim = $2 AND scoring = 'code' RETURNING id`,
    [id, claim, JSON.stringify(r.facts), JSON.stringify(r.report), r.score, r.next]
  );
  return result.rows.length > 0;
}

export async function saveModelScore(
  id: string,
  claim: string,
  r: { grades: unknown; report: unknown; score: number }
): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds SET grades = $3, report = $4, score = $5, scoring = 'done'
      WHERE id = $1 AND score_claim = $2 AND scoring = 'model' RETURNING id`,
    [id, claim, JSON.stringify(r.grades), JSON.stringify(r.report), r.score]
  );
  return result.rows.length > 0;
}

/** Give the job back; after a failure, not to be tried again for `retrySeconds`. */
export async function releaseScoring(id: string, claim: string): Promise<void> {
  await query(`UPDATE ai_rounds SET score_claim = NULL, score_lease_until = NULL WHERE id = $1 AND score_claim = $2`, [id, claim]);
}

export async function failScoring(
  id: string,
  claim: string,
  f: { stage: "code" | "model"; giveUp: boolean; retrySeconds: number }
): Promise<void> {
  await query(
    `UPDATE ai_rounds
        SET score_claim = NULL, score_lease_until = clock_timestamp() + make_interval(secs => $3),
            score_attempts = score_attempts + CASE WHEN $4 = 'code' THEN 1 ELSE 0 END,
            model_attempts = model_attempts + CASE WHEN $4 = 'model' THEN 1 ELSE 0 END,
            scoring = CASE WHEN $5 THEN 'model_failed' ELSE scoring END
      WHERE id = $1 AND score_claim = $2`,
    [id, claim, f.retrySeconds, f.stage, f.giveUp]
  );
}

/** Ask for the model's part again. False unless it had been given up on. */
export async function retryModel(id: string, maxAttempts: number): Promise<boolean> {
  const result = await query(
    `UPDATE ai_rounds SET scoring = 'model', score_lease_until = NULL
      WHERE id = $1 AND scoring = 'model_failed' AND model_attempts < $2 RETURNING id`,
    [id, maxAttempts]
  );
  return result.rows.length > 0;
}
