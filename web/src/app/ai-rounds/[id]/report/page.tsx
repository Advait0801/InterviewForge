"use client";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Protected } from "@/components/auth/protected";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { LoadingState, StatePanel } from "@/components/ui/state-panel";
import { Score, Replay } from "@/components/ai-rounds/report";
import { message } from "@/components/ai-rounds/session";
import { api, ApiError, type AiReport } from "@/lib/api";
import { useApiResource } from "@/hooks/use-api-resource";

async function afterFinish<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (e) {
    if (e instanceof ApiError && e.code === "round_active")
      return "active" as const;
    throw e;
  }
}
function Report({ id }: { id: string }) {
  const load = useCallback(() => afterFinish(api.getAiReport(id)), [id]);
  const timeline = useCallback(() => afterFinish(api.getAiReplay(id)), [id]);
  const result = useApiResource(load);
  const replay = useApiResource(timeline);
  const [retrying, busy] = useState(false);
  const [failure, fail] = useState("");
  const [retried, setRetried] = useState<AiReport | null>(null);
  const { data, loading, error, reload } = result;
  const report = retried ?? data;
  useEffect(() => {
    if (
      !report ||
      report === "active" ||
      loading ||
      error ||
      !["running_tests", "grading"].includes(report.scoring ?? "")
    )
      return;
    const timer = setTimeout(async () => {
      await reload();
      setRetried(null);
    }, 3000);
    return () => clearTimeout(timer);
  }, [report, loading, error, reload]);
  async function retry() {
    busy(true);
    fail("");
    try {
      setRetried(await api.retryAiReport(id));
    } catch (e) {
      fail(message(e));
    } finally {
      busy(false);
    }
  }
  const active = report === "active" || replay.data === "active";
  return (
    <PageShell>
      <div className="mx-auto w-full max-w-4xl space-y-6 wrap-anywhere">
        <Link className="font-medium text-primary" href="/ai-rounds">
          ← All rounds
        </Link>
        <h1 className="text-3xl font-bold">
          {report && report !== "active" ? report.project.title + " · " : ""}
          Round report
        </h1>
        {active ? (
          <StatePanel
            title="Round in progress"
            action={
              <a className="text-primary underline" href={"/ai-rounds/" + id}>
                Continue round
              </a>
            }
          />
        ) : (
          <>
            {loading && !report && <LoadingState />}
            {(error || result.missing) && (
              <StatePanel
                title={
                  result.missing ? "Report not found" : "Couldn’t load report"
                }
                description={error ?? undefined}
                action={<Button onClick={reload}>Retry</Button>}
              />
            )}
            {failure && <p role="alert">{failure}</p>}
            {report && (
              <Score report={report} retry={retry} retrying={retrying} />
            )}
            {replay.loading ? (
              <LoadingState label="Loading replay…" />
            ) : replay.data && replay.data !== "active" ? (
              <Replay replay={replay.data} />
            ) : (
              <StatePanel
                title={
                  replay.missing ? "Replay not found" : "Couldn’t load replay"
                }
                description={replay.error ?? undefined}
                action={<Button onClick={replay.reload}>Retry</Button>}
              />
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}
export default function Page() {
  const { id } = useParams<{ id: string }>();
  return (
    <Protected>
      <Report id={id} key={id} />
    </Protected>
  );
}
