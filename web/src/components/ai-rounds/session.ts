import { api, ApiError, type AiRound } from "@/lib/api";

type Action = "Run" | "Send" | "Next" | "Finish";
type State = {
  round: AiRound;
  drafts: Map<string, string>;
  saving: boolean;
  saveError: string;
  conflict: boolean;
  resolving: boolean;
  expired: boolean;
  action: Action | null;
  error: string;
  question: string;
  reply: string;
  chatError: string;
};

export function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Request failed. Please try again.";
}
function ended(error: unknown) {
  return (
    error instanceof ApiError &&
    (error.code === "time_up" || error.code === "round_finished")
  );
}

// One session per mounted round. Event handlers and asynchronous continuations
// always read the same current snapshot, including edits made between awaits.
export class RoundSession {
  private state: State;
  private listeners = new Set<() => void>();
  private pending?: Promise<boolean>;
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private generation = 0;
  private complete = false;
  deadline: number;
  constructor(
    round: AiRound,
    received: number,
    private report: () => void,
  ) {
    this.deadline = received + round.remainingMs;
    this.state = {
      round,
      drafts: new Map(),
      saving: false,
      saveError: "",
      conflict: false,
      resolving: false,
      expired: false,
      action: null,
      error: "",
      question: "",
      reply: "",
      chatError: "",
    };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((fn) => fn());
  }
  private patch(change: Partial<AiRound>) {
    this.generation++;
    this.update({ round: { ...this.state.round, ...change } });
  }
  dispose() {
    clearTimeout(this.timer);
    this.generation++;
    this.controller?.abort();
  }
  edit(path: string, content: string) {
    const { round, expired, action, resolving } = this.state;
    const file = round.files.find((f) => f.path === path);
    if (!file?.editable || expired || action === "Finish" || resolving) return;
    const drafts = new Map(this.state.drafts);
    // Even a revert is a new edit if the server is receiving an intermediate value.
    if (content === file.content && !this.pending) drafts.delete(path);
    else drafts.set(path, content);
    this.update({
      drafts,
      ...(!drafts.size && !this.state.conflict ? { saveError: "" } : {}),
    });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), 4000);
  }
  private async write() {
    const { round, drafts } = this.state;
    this.update({ saving: true, saveError: "" });
    try {
      const { revision } = await api.saveAiFiles(
        round.id,
        round.revision,
        Array.from(drafts, ([path, content]) => ({ path, content })),
      );
      const remaining = new Map(this.state.drafts);
      const files = round.files.map((file) => {
        const content = drafts.get(file.path) ?? file.content;
        if (remaining.get(file.path) === content) remaining.delete(file.path);
        return { ...file, content };
      });
      this.patch({ revision, files });
      this.update({ drafts: remaining });
      return true;
    } catch (error) {
      if (ended(error)) {
        // The server has already closed its save window. Finish is idempotent.
        this.deadline = 0;
        this.update({ expired: true, saveError: message(error) });
        this.controller?.abort();
        await this.finish();
        return false;
      }
      this.update({
        saveError: message(error),
        conflict: error instanceof ApiError && error.code === "stale_revision",
      });
      return false;
    } finally {
      this.pending = undefined;
      this.update({ saving: false });
    }
  }
  async save(flush = false) {
    do {
      if (this.complete || this.state.conflict || this.state.resolving)
        return false;
      if (!this.state.drafts.size) return true;
      this.pending ??= this.write();
      if (!(await this.pending)) return false;
    } while (flush);
    return true;
  }
  private async finish() {
    try {
      await api.finishAiRound(this.state.round.id);
    } catch (error) {
      if (!ended(error)) {
        this.update({ error: message(error) });
        return false;
      }
    }
    this.leave();
    return true;
  }
  private leave() {
    if (this.complete) return;
    this.complete = true;
    clearTimeout(this.timer);
    this.controller?.abort();
    this.report();
  }
  async refresh(choice?: "mine" | "other") {
    if (this.complete || this.state.resolving) return;
    if (choice) this.update({ resolving: true, error: "" });
    const generation = ++this.generation;
    try {
      const round = await api.getAiRound(this.state.round.id);
      if (this.complete || generation !== this.generation) return;
      const { drafts, round: current } = this.state;
      if (!this.state.expired)
        this.deadline = performance.now() + round.remainingMs;
      if (round.status === "finished" && !drafts.size) {
        this.leave();
        return;
      }
      if (choice) {
        this.update({
          round,
          drafts: choice === "mine" ? drafts : new Map(),
          conflict: false,
          saveError: "",
          resolving: false,
        });
        if (choice === "mine" && !(await this.save(true))) return;
        if (this.state.expired) void this.act("Finish");
      } else {
        const changed = round.revision !== current.revision;
        if (changed && drafts.size && !this.pending)
          this.update({
            conflict: true,
            saveError: "Another tab saved changes.",
          });
        // Never advance the base revision under local edits.
        this.update({
          round:
            drafts.size || this.pending
              ? { ...round, revision: current.revision, files: current.files }
              : round,
        });
        if (round.status === "finished" || round.remainingMs === 0)
          this.expire();
      }
    } catch (error) {
      this.update({ error: message(error) });
    } finally {
      if (choice) this.update({ resolving: false });
    }
  }
  expire() {
    if (this.state.expired || this.complete) return;
    this.deadline = 0;
    this.update({ expired: true });
    this.controller?.abort();
    if (this.state.action !== "Finish") void this.act("Finish");
  }
  stop() {
    this.controller?.abort();
  }
  private async chat(text: string, signal: AbortSignal) {
    const { round } = this.state;
    try {
      const { question, reply } = await api.chatAiRound(
        round.id,
        text,
        (event) => {
          if (event.type === "delta")
            this.update({ reply: this.state.reply + event.text });
        },
        signal,
      );
      this.patch({
        messages: [
          ...this.state.round.messages.filter(
            (m) => m.id !== question.id && m.id !== reply.id,
          ),
          question,
          reply,
        ],
        chat: { ...this.state.round.chat, busy: false },
      });
      return true;
    } catch (error) {
      if (ended(error)) throw error;
      const code = error instanceof ApiError ? error.code : null;
      if (code === "chat_busy")
        this.patch({ chat: { busy: true, closed: null } });
      else if (code === "assistant_budget_used" || code === "message_limit")
        this.patch({
          chat: {
            busy: false,
            closed: code === "message_limit" ? "message_limit" : "budget_used",
          },
        });
      else if (!signal.aborted) {
        const delay =
          error instanceof ApiError &&
          error.status === 429 &&
          error.retryAfterSeconds;
        this.update({
          chatError:
            (error instanceof ApiError && error.status !== 502
              ? error.message
              : "Reply interrupted. Send your message again.") +
            (delay ? " Try again in " + delay + " seconds." : ""),
        });
      }
      return false;
    }
  }
  async act(action: Action, text = "") {
    const { round, expired } = this.state;
    if (
      this.complete ||
      (this.state.action &&
        !(expired && action === "Finish" && this.state.action !== "Finish")) ||
      (expired && action !== "Finish")
    )
      return false;
    this.update({ action, error: "" });
    if (action === "Send") {
      this.controller = new AbortController();
      this.update({ question: text, reply: "", chatError: "" });
    }
    try {
      if (!(await this.save(true)) || this.snapshot().action !== action)
        return false;
      switch (action) {
        case "Run": {
          const { run } = await api.runAiTests(round.id);
          this.patch({ lastRun: run });
          break;
        }
        case "Next": {
          const next = await api.nextAiPart(round.id, round.currentPart);
          if (this.state.expired) return false;
          this.deadline = performance.now() + next.remainingMs;
          this.patch({
            currentPart: next.currentPart,
            parts: next.parts,
            remainingMs: next.remainingMs,
          });
          if (next.status === "finished") this.expire();
          break;
        }
        case "Finish":
          return await this.finish();
        case "Send":
          if (!this.controller || this.controller.signal.aborted) return false;
          return await this.chat(text, this.controller.signal);
      }
      return true;
    } catch (error) {
      if (ended(error)) this.expire();
      else if (error instanceof ApiError && error.code === "part_changed")
        await this.refresh();
      else this.update({ error: message(error) });
      return false;
    } finally {
      if (action === "Send") {
        this.controller = undefined;
        this.update({ question: "", reply: "" });
      }
      if (this.state.action === action) this.update({ action: null });
    }
  }
}
