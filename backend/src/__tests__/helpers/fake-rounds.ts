/**
 * An in-memory stand-in for ai-rounds.repository, for tests of what the service does around it.
 * The SQL itself, and real races, are checked on Postgres by scripts/verify_ai_coding_round.ts.
 */
import type * as real from "../../repositories/ai-rounds.repository";
import type { FileRow, FlawRow, MessageRow, RoundRow, RunRow } from "../../repositories/ai-rounds.repository";

type Stored = {
  row: RoundRow & { chat_claim: string | null; score_claim: string | null };
  files: FileRow[];
  parts: Array<{ part: string; started_at: Date }>;
  messages: MessageRow[];
  runs: RunRow[];
  flaws: FlawRow[];
};

export function fakeRounds() {
  const rounds = new Map<string, Stored>();
  let nextId = 1;
  const get = (id: string) => rounds.get(id)!;
  const seen = (r: Stored): RoundRow => {
    const left = new Date(r.row.ends_at).getTime() - Date.now();
    return { ...r.row, chat_busy: r.row.chat_claim !== null, remaining_ms: Math.max(0, left), past_end: left <= 0, past_grace: left <= -30_000 };
  };
  const finish = (r: Stored) => {
    if (r.row.status !== "active") return false;
    Object.assign(r.row, { status: "finished", scoring: "code", finished_at: new Date(), finish_reason: seen(r).past_end ? "time_up" : "finished", chat_claim: null });
    return true;
  };

  const repo: { [K in keyof typeof real]: (typeof real)[K] } = {
    async insertRound(_db, r) {
      if ([...rounds.values()].some((x) => x.row.user_id === r.userId && x.row.status === "active")) return false;
      rounds.set(r.id, {
        row: {
          id: r.id, user_id: r.userId, project_slug: r.slug, status: "active", current_part: r.part, revision: 0,
          started_at: new Date(), ends_at: new Date(Date.now() + r.minutes * 60_000), finished_at: null, finish_reason: null,
          chat_busy: false, chat_attempts: 0, llm_cost_usd: 0, scoring: null, score_attempts: 0, model_attempts: 0,
          code_facts: null, grades: null, report: null, score: null, remaining_ms: 0, past_end: false, past_grace: false,
          chat_claim: null, score_claim: null,
        },
        files: [], parts: [], messages: [], runs: [], flaws: [],
      });
      return true;
    },
    async lockUser() {},
    async startsAgainIn(_db, userId, limit, hours) {
      const cutoff = Date.now() - hours * 3_600_000;
      const starts = [...rounds.values()].filter((r) => r.row.user_id === userId).map((r) => new Date(r.row.started_at).getTime());
      const nth = starts.filter((t) => t > cutoff).sort((a, b) => b - a)[limit - 1];
      return nth === undefined ? null : Math.max(1, Math.ceil((nth - cutoff) / 1000));
    },
    async insertPart(_db, id, part) { get(id).parts.push({ part, started_at: new Date() }); },
    async findActiveId(userId) { return [...rounds.values()].find((r) => r.row.user_id === userId && r.row.status === "active")?.row.id ?? null; },
    async findOwnRound(id, userId) { const r = rounds.get(id); return r?.row.user_id === userId ? seen(r) : null; },
    async listRounds(userId) { return [...rounds.values()].filter((r) => r.row.user_id === userId).map(seen); },
    async lockRound(_db, id) { const r = rounds.get(id); return r ? seen(r) : null; },
    async listFiles(id) { return get(id).files.map((f) => ({ ...f })); },
    async upsertFile(_db, id, file) { const r = get(id); r.files = [...r.files.filter((f) => f.path !== file.path), { ...file }]; },
    async bumpRevision(_db, id) { return ++get(id).row.revision; },
    async setPart(_db, id, part) { get(id).row.current_part = part; },
    async listParts(id) { return get(id).parts; },
    async countRuns(id) { return get(id).runs.filter((r) => r.kind === "candidate").length; },
    async insertRun(_db, id, run) { const stored = { ...run, id: String(nextId++), created_at: new Date() }; get(id).runs.push(stored); return stored; },
    async dropRunDetail(_db, id) { for (const r of get(id).runs) r.detail = null; },
    async listRuns(id) { return get(id).runs; },
    async claimChat(id, claim) {
      const { row } = get(id);
      if (row.status !== "active" || row.chat_claim) return false;
      Object.assign(row, { chat_claim: claim, chat_attempts: row.chat_attempts + 1 });
      return true;
    },
    async renewChat() {},
    async releaseChat(id, claim) { const { row } = get(id); if (row.chat_claim === claim) row.chat_claim = null; },
    async holdsChat(_db, id, claim) { return get(id).row.chat_claim === claim; },
    async listMessages(id) { return get(id).messages; },
    async insertMessage(_db, id, m) {
      const row: MessageRow = { id: String(nextId++), part: m.part, role: m.role, content: m.content, created_at: m.at };
      get(id).messages.push(row);
      return row;
    },
    async addUsage(id, _calls, cost) { get(id).row.llm_cost_usd += cost; },
    async listFlaws(id) { return get(id).flaws; },
    async insertFlaw(_db, id, f) {
      if (get(id).flaws.some((x) => x.part === f.part)) return false;
      get(id).flaws.push({ part: f.part, flaw_id: f.flawId, had_before: f.hadBefore, served_at: new Date(), adopted_at: null, removed_at: null });
      return true;
    },
    async setFlawPresent(_db, id, part, present) {
      const f = get(id).flaws.find((x) => x.part === part)!;
      if (present) Object.assign(f, { adopted_at: f.adopted_at ?? new Date(), removed_at: null });
      else if (f.adopted_at) f.removed_at ??= new Date();
    },
    async finishRound(id) { return finish(get(id)); },
    async finishOverdue(_grace, userId = null) {
      return [...rounds.values()].filter((r) => (!userId || r.row.user_id === userId) && seen(r).past_grace && finish(r)).map((r) => r.row.id);
    },
    async listUnscored() { return [...rounds.values()].filter((r) => ["code", "model"].includes(r.row.scoring ?? "")).map((r) => r.row.id); },
    async claimScoring(id, claim) {
      const r = get(id);
      if (!["code", "model"].includes(r.row.scoring ?? "") || r.row.score_claim) return null;
      r.row.score_claim = claim;
      return seen(r);
    },
    async renewScoring(id, claim) { return get(id).row.score_claim === claim; },
    async saveCodeScore(id, claim, r) {
      if (get(id).row.score_claim !== claim) return false;
      Object.assign(get(id).row, { code_facts: r.facts, report: r.report, score: r.score, scoring: r.next });
      return true;
    },
    async saveModelScore(id, claim, r) {
      if (get(id).row.score_claim !== claim) return false;
      Object.assign(get(id).row, { grades: r.grades, report: r.report, score: r.score, scoring: "done" });
      return true;
    },
    async releaseScoring(id) { get(id).row.score_claim = null; },
    async failScoring(id, _claim, f) {
      const { row } = get(id);
      row.score_claim = null;
      if (f.stage === "code") row.score_attempts++;
      else row.model_attempts++;
      if (f.giveUp) row.scoring = "model_failed";
    },
    async retryModel(id, max) {
      const { row } = get(id);
      if (row.scoring !== "model_failed" || row.model_attempts >= max) return false;
      row.scoring = "model";
      return true;
    },
  };
  return { repo, rounds, get };
}
