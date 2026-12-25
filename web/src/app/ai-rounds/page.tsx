"use client";
import Link from "next/link";
import { useState } from "react";
import { Protected } from "@/components/auth/protected";
import { PageShell } from "@/components/layout/page-shell";
import { Card } from "@/components/ui/card";
import { Button, buttonStyles } from "@/components/ui/button";
import { StatePanel, LoadingState } from "@/components/ui/state-panel";
import { useApiResource } from "@/hooks/use-api-resource";
import { api, ApiError } from "@/lib/api";
import { message } from "@/components/ai-rounds/session";

async function load() {
  const [catalog, { rounds }] = await Promise.all([
    api.listAiProjects(),
    api.listAiRounds(),
  ]);
  return {
    ...catalog,
    active: rounds.find((r) => r.status === "active"),
    history: rounds.filter((r) => r.status === "finished"),
  };
}
function Lobby() {
  const { data, loading, error, missing, reload } = useApiResource(load);
  const [starting, start] = useState("");
  const [notice, tell] = useState("");
  async function begin(slug: string, title: string) {
    if (
      starting ||
      !window.confirm(
        "Start " +
          title +
          "? The clock starts immediately and can’t be paused.",
      )
    )
      return;
    start(slug);
    tell("");
    try {
      const round = await api.startAiRound(slug);
      // Enter a separate document so browser Back also fires beforeunload.
      window.location.assign("/ai-rounds/" + round.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === "round_active") await reload();
      else tell(message(e));
      start("");
    }
  }
  return (
    <PageShell>
      <div className="mx-auto w-full max-w-5xl space-y-6 wrap-anywhere">
        <header>
          <p className="text-sm font-semibold text-primary">Coding practice</p>
          <h1 className="mt-2 text-3xl font-bold">AI Round</h1>
          <p className="mt-2 text-text-secondary">
            Fix a bug, add a feature and improve performance in one codebase.
          </p>
        </header>
        {loading ? (
          <LoadingState />
        ) : error || missing || !data ? (
          <StatePanel
            title={missing ? "Projects not found" : "Couldn’t load rounds"}
            description={error ?? undefined}
            action={<Button onClick={reload}>Retry</Button>}
          />
        ) : (
          <>
            {data.active && (
              <Card className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm text-primary">In progress</p>
                  <h2 className="text-xl font-bold">
                    {data.active.project.title}
                  </h2>
                </div>
                <a
                  className={buttonStyles()}
                  href={"/ai-rounds/" + data.active.id}
                >
                  Continue
                </a>
              </Card>
            )}
            <section className="rounded-xl border-l-4 border-primary bg-primary/5 p-4">
              <h2 className="font-semibold">Before you start</h2>
              <p className="mt-1 whitespace-pre-wrap leading-relaxed">
                {data.disclosure}
              </p>
            </section>
            {notice && (
              <p role="alert" className="text-error">
                {notice}
              </p>
            )}
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.projects.map((p) => (
                <Card key={p.slug} className="flex min-w-0 flex-col gap-3">
                  <p className="text-sm font-medium text-primary">
                    {p.language === "python3" ? "Python 3" : "JavaScript"} ·{" "}
                    {p.durationMinutes} min
                  </p>
                  <h2 className="text-xl font-bold">{p.title}</h2>
                  <ol className="flex-1 list-decimal space-y-1 pl-5 text-sm leading-6 text-text-secondary">
                    {p.parts.map((part) => (
                      <li key={part.id}>{part.title}</li>
                    ))}
                  </ol>
                  {!data.active && (
                    <Button
                      aria-label={"Start " + p.title}
                      disabled={!!starting}
                      loading={starting === p.slug}
                      onClick={() => begin(p.slug, p.title)}
                    >
                      Start round
                    </Button>
                  )}
                </Card>
              ))}
            </div>
            {!data.projects.length && (
              <StatePanel
                title="No projects available"
                action={<Button onClick={reload}>Refresh</Button>}
              />
            )}
            <h2 className="text-xl font-semibold">Past rounds</h2>
            {data.history.length ? (
              data.history.map((r) => (
                <Link
                  key={r.id}
                  href={"/ai-rounds/" + r.id + "/report"}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4 hover:border-primary"
                >
                  <span className="font-semibold">{r.project.title}</span>
                  <span>{new Date(r.startedAt).toLocaleDateString()}</span>
                  <span>
                    {r.score === null
                      ? r.scoring?.replaceAll("_", " ")
                      : r.score + " / 100"}
                  </span>
                  <span className="text-primary">View report →</span>
                </Link>
              ))
            ) : (
              <p className="text-text-secondary">
                Your reports will appear here after you finish a round.
              </p>
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}
export default function Page() {
  return (
    <Protected>
      <Lobby />
    </Protected>
  );
}
