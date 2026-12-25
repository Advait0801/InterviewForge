import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { offsetLabel } from "@/components/interview/replay-timeline";
import type { AiRound } from "@/lib/api";
import { Files } from "./files";
import { Chat } from "./chat";
import { Tests } from "./tests-panel";
import { RoundSession } from "./session";

function Clock({ session }: { session: RoundSession }) {
  const [seconds, set] = useState(
    Math.ceil(session.snapshot().round.remainingMs / 1000),
  );
  const [warning, warn] = useState("");
  const previous = useRef(Infinity);
  useEffect(() => {
    if (!warning) return;
    const id = setTimeout(() => warn(""), 10000);
    return () => clearTimeout(id);
  }, [warning]);
  useEffect(() => {
    function tick() {
      const left = Math.max(
        0,
        Math.ceil((session.deadline - performance.now()) / 1000),
      );
      set(left);
      if (!left) session.expire();
      else if (left <= 120 && previous.current > 120)
        warn("Two minutes or less remaining");
      else if (left <= 600 && previous.current > 600)
        warn("Ten minutes or less remaining");
      previous.current = Math.min(previous.current, left);
    }
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [session]);
  return (
    <div className={seconds <= 600 ? "text-warning" : ""}>
      <span role="timer" className="font-mono text-base font-semibold">
        {offsetLabel(seconds)}
      </span>
      <span
        role="alert"
        className="absolute top-full right-2 z-10 rounded-lg border border-border bg-surface p-2 shadow empty:hidden"
      >
        {warning}
      </span>
    </div>
  );
}

const panes = ["Editor", "Tests", "Chat"];
export function Workspace({
  round: initial,
  received,
}: {
  round: AiRound;
  received: number;
}) {
  const router = useRouter();
  const [session] = useState(
    () =>
      new RoundSession(initial, received, () =>
        router.replace("/ai-rounds/" + initial.id + "/report"),
      ),
  );
  const state = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
    session.snapshot,
  );
  const {
    round,
    drafts,
    conflict,
    saving,
    saveError,
    expired,
    action,
    error,
    resolving,
  } = state;
  const [pane, select] = useState("Editor");
  const index = round.parts.findIndex((p) => p.id === round.currentPart);
  const part = round.parts[index];
  const later = round.parts.slice(index + 1);
  const dirty = drafts.size > 0;
  const summary = useRef<HTMLElement>(null);
  const previousPart = useRef(part.id);
  useEffect(() => {
    if (part.id !== previousPart.current) {
      previousPart.current = part.id;
      summary.current?.focus();
    }
  }, [part.id]);
  useEffect(() => {
    function visibility() {
      if (document.hidden) void session.save(true);
      else void session.refresh();
    }
    function unload(e: BeforeUnloadEvent) {
      if (session.snapshot().drafts.size) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("beforeunload", unload);
    return () => {
      session.dispose();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("beforeunload", unload);
    };
  }, [session]);
  useEffect(() => {
    if (!round.chat.busy || round.chat.closed || action === "Send") return;
    const timer = setInterval(() => void session.refresh(), 3500);
    return () => clearInterval(timer);
  }, [round.chat.busy, round.chat.closed, action, session]);
  function finish() {
    const failures = round.lastRun?.tests.filter((t) => !t.passed).length;
    if (
      expired ||
      window.confirm(
        [
          "Finish this round? Only saved work counts. Nothing can be changed afterwards.",
          failures ? "Some tests failed in your last run." : "",
          later.length ? "You haven’t reached all parts." : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )
    )
      void session.act("Finish");
  }
  function panel(name: string) {
    return (
      (pane === name ? "flex" : "hidden") +
      " min-h-0 min-w-0 flex-col overflow-auto bg-surface xl:flex"
    );
  }
  return (
    <main className="flex h-dvh min-h-96 flex-col wrap-anywhere bg-background text-sm">
      <header className="relative flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface p-2 sm:px-4">
        <Link
          href="/ai-rounds"
          className="text-primary"
          onNavigate={(event) => {
            if (dirty && !window.confirm("Leave with unsaved changes?"))
              event.preventDefault();
          }}
        >
          ← Rounds
        </Link>
        <h1 className="order-last w-full font-semibold sm:order-none sm:w-auto sm:min-w-0 sm:flex-1">
          {round.project.title} · {index + 1}/{round.parts.length} ·{" "}
          {part.title}
        </h1>
        <div className="ml-auto">
          <Clock session={session} />
        </div>
        <Button
          size="sm"
          onClick={finish}
          disabled={!!action || resolving || conflict}
          loading={action === "Finish"}
          loadingLabel="Finishing…"
        >
          Finish
        </Button>
      </header>
      <div className="flex max-h-[30dvh] shrink-0 flex-wrap items-center gap-2 overflow-auto border-b border-border px-3 py-2">
        <details className="min-w-0 flex-1" key={part.id} open>
          <summary
            ref={summary}
            className="cursor-pointer font-semibold text-primary"
          >
            Part brief
          </summary>
          <p className="my-2 whitespace-pre-wrap">{part.brief}</p>
          {later.length > 0 && (
            <p className="text-xs text-text-secondary">
              Up next · {later.map((p) => p.title).join(" → ")}
            </p>
          )}
        </details>
        {later.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!action || expired || resolving || conflict}
            onClick={() => {
              if (
                window.confirm(
                  "Move to the next part? You can’t go back, but you can still edit all your working files.",
                )
              )
                void session.act("Next");
            }}
          >
            Next part
          </Button>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1 text-xs">
        <span
          role="status"
          className={saveError ? "text-error" : "text-text-secondary"}
        >
          {saving
            ? "Saving"
            : saveError
              ? "Couldn’t save. " + saveError
              : dirty
                ? "Unsaved changes"
                : "Saved"}
        </span>
        {conflict ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={resolving}
              onClick={() => session.refresh("other")}
            >
              Use the other version
            </Button>
            <Button
              size="sm"
              disabled={resolving}
              onClick={() => session.refresh("mine")}
            >
              Keep mine
            </Button>
          </>
        ) : (
          saveError && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => (expired ? finish() : session.save(true))}
            >
              Retry
            </Button>
          )
        )}
        {expired && <span role="alert">Time’s up. Editing is locked.</span>}
        {error && (
          <span role="alert" className="text-error">
            {error}
          </span>
        )}
      </div>
      <div className="grid grid-cols-3 border-b border-border xl:hidden">
        {panes.map((name) => (
          <button
            key={name}
            aria-pressed={pane === name}
            onClick={(e) => {
              select(name);
              e.currentTarget.focus();
            }}
            className="p-2 font-medium aria-pressed:bg-primary/10 aria-pressed:text-primary"
          >
            {name}
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-rows-1 gap-px bg-border xl:grid-cols-[minmax(656px,2.3fr)_1fr_1.2fr]">
        <section
          aria-label="Files and editor"
          className={panel("Editor") + " xl:flex-row"}
        >
          <Files
            round={round}
            drafts={drafts}
            locked={expired || action === "Finish" || resolving}
            edit={(path, value) => session.edit(path, value)}
          />
        </section>
        <section aria-label="Test results" className={panel("Tests")}>
          <Tests
            round={round}
            dirty={dirty}
            running={action === "Run"}
            disabled={!!action || expired || conflict || resolving}
            run={() => session.act("Run")}
          />
        </section>
        <section aria-label="Assistant chat" className={panel("Chat")}>
          <Chat session={session} state={state} />
        </section>
      </div>
    </main>
  );
}
