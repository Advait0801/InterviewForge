import type { AiRound } from "@/lib/api";
import { Button } from "@/components/ui/button";
export function Tests({
  round,
  dirty,
  run,
  disabled,
  running,
}: {
  round: AiRound;
  dirty: boolean;
  run: () => void;
  disabled: boolean;
  running: boolean;
}) {
  const result = round.lastRun;
  return (
    <>
      <div className="flex items-center justify-between border-b border-border p-3">
        <h2 className="font-semibold">Tests</h2>
        <Button
          size="sm"
          disabled={disabled}
          loading={running}
          loadingLabel="Running…"
          onClick={run}
        >
          Run
        </Button>
      </div>
      <div className="space-y-4 overflow-auto p-3">
        {running && <p role="status">Running tests for all parts reached…</p>}
        {!result && !running && (
          <p className="text-text-secondary">
            Run the visible tests to check your saved files.
          </p>
        )}
        {result && (
          <>
            {(dirty || result.revision < round.revision) && (
              <p className="text-warning">Files changed since this run.</p>
            )}
            {result.stopped !== "done" && (
              <p role="alert">Run cut short. Some tests never got to run.</p>
            )}
            {!result.tests.length && <p>No results returned.</p>}
            {round.parts.map((part) => {
              const tests = result.tests
                .filter((t) => t.part === part.id)
                .sort((a, b) => Number(a.passed) - Number(b.passed));
              return tests.length ? (
                <section key={part.id}>
                  <h3 className="mb-2 font-semibold">
                    {part.title} · {tests.filter((t) => t.passed).length}/
                    {tests.length} passed
                  </h3>
                  {tests.map((t) => (
                    <details
                      key={t.name}
                      className="border-t border-border py-2"
                    >
                      <summary title={t.name} className="cursor-pointer">
                        <span
                          className={t.passed ? "text-accent" : "text-error"}
                        >
                          {t.passed ? "Pass" : "Fail"}
                        </span>{" "}
                        ·{" "}
                        {(t.name.includes(" > ")
                          ? t.name.split(" > ")
                          : t.name.split(".")
                        )
                          .at(-1)
                          ?.replaceAll("_", " ")}
                      </summary>
                      <p className="my-2 font-mono text-xs">{t.name}</p>
                      {!t.passed && (
                        <pre
                          tabIndex={0}
                          className="max-h-64 overflow-auto rounded-lg bg-background p-2 text-xs"
                        >
                          {[t.error, t.output].filter(Boolean).join("\n") ||
                            "No output"}
                        </pre>
                      )}
                    </details>
                  ))}
                </section>
              ) : null;
            })}
          </>
        )}
      </div>
    </>
  );
}
