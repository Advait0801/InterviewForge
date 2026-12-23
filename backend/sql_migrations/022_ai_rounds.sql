-- The AI-assisted coding round (D-083): a timed session on one multi-file project (D-081), with
-- the chat assistant (D-082) beside it. The server owns the clock, the files, the chat, which
-- planted flaws were served, and the score.

CREATE TABLE IF NOT EXISTS ai_rounds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_slug TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished')),
    current_part TEXT NOT NULL,
    -- Goes up by one with every save that changes something; a save must name the one it builds on.
    revision INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ends_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ,
    finish_reason TEXT CHECK (finish_reason IN ('finished', 'time_up')),

    -- Held by the one chat reply being written. A crashed server's claim lapses at chat_lease_until.
    chat_claim UUID,
    chat_lease_until TIMESTAMPTZ,
    chat_attempts INTEGER NOT NULL DEFAULT 0,
    -- Estimated spend, grading included (as interview_sessions, D-067).
    llm_calls INTEGER NOT NULL DEFAULT 0,
    llm_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,

    -- Scoring runs after the round, in two steps that can each be retried on their own: running
    -- code, then the grading model. NULL while the round is active.
    scoring TEXT CHECK (scoring IN ('code', 'model', 'model_failed', 'done')),
    score_claim UUID,
    -- While claimed: when the claim lapses. Otherwise: not before this time.
    score_lease_until TIMESTAMPTZ,
    score_attempts INTEGER NOT NULL DEFAULT 0,
    model_attempts INTEGER NOT NULL DEFAULT 0,
    -- What running the code showed, what the model answered, and the report made from both.
    -- Server-side only: services/ai-round-views.ts decides what leaves.
    code_facts JSONB,
    grades JSONB,
    report JSONB,
    score INTEGER CHECK (score BETWEEN 0 AND 100),
    CHECK ((status = 'active') = (finished_at IS NULL)),
    CHECK ((status = 'active') = (scoring IS NULL))
);

-- One active round per user, whatever two tabs do at once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_rounds_one_active ON ai_rounds(user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ai_rounds_user ON ai_rounds(user_id, started_at DESC);
-- The sweep: rounds whose time ran out, and finished rounds still to be scored.
CREATE INDEX IF NOT EXISTS idx_ai_rounds_ends ON ai_rounds(ends_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ai_rounds_unscored ON ai_rounds(score_lease_until) WHERE scoring IN ('code', 'model');

-- When the candidate reached each part.
CREATE TABLE IF NOT EXISTS ai_round_parts (
    round_id UUID NOT NULL REFERENCES ai_rounds(id) ON DELETE CASCADE,
    part TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (round_id, part)
);

-- The candidate's latest version of each file they changed.
CREATE TABLE IF NOT EXISTS ai_round_files (
    round_id UUID NOT NULL REFERENCES ai_rounds(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (round_id, path)
);

-- The chat. A question is stored together with its whole reply, or not at all.
CREATE TABLE IF NOT EXISTS ai_round_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    round_id UUID NOT NULL REFERENCES ai_rounds(id) ON DELETE CASCADE,
    part TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_round_messages_round ON ai_round_messages(round_id, id);

-- Planted flaws the assistant handed over, recorded before their code went out. The key allows
-- one per part.
CREATE TABLE IF NOT EXISTS ai_round_flaws (
    round_id UUID NOT NULL REFERENCES ai_rounds(id) ON DELETE CASCADE,
    part TEXT NOT NULL,
    flaw_id TEXT NOT NULL,
    served_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- The candidate's own code already had the flaw's lines, so finding them later proves nothing.
    had_before BOOLEAN NOT NULL,
    -- First save that had the flaw's lines in it, and the save that last took them out.
    adopted_at TIMESTAMPTZ,
    removed_at TIMESTAMPTZ,
    PRIMARY KEY (round_id, part)
);

-- Runs of the visible tests. 'check' runs are the server's own, before a reply that could carry a
-- flaw; the candidate is never shown them and gets no credit for them.
CREATE TABLE IF NOT EXISTS ai_round_runs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    round_id UUID NOT NULL REFERENCES ai_rounds(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('candidate', 'check')),
    revision INTEGER NOT NULL,
    -- { path: SHA-256 } of the changed files it ran, to tell later whether a file has changed since.
    file_hashes JSONB NOT NULL,
    stopped TEXT NOT NULL CHECK (stopped IN ('done', 'time_limit', 'crashed')),
    -- [{ name, passed }]
    results JSONB NOT NULL,
    -- [{ error, output }] beside them, for the candidate's latest run only.
    detail JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_ai_round_runs_round ON ai_round_runs(round_id, id);
