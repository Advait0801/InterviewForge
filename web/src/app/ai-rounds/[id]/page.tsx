"use client";
import { useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Protected } from "@/components/auth/protected";
import { Workspace } from "@/components/ai-rounds/workspace";
import { LoadingState, StatePanel } from "@/components/ui/state-panel";
import { Button } from "@/components/ui/button";
import { useApiResource } from "@/hooks/use-api-resource";
import { api } from "@/lib/api";

function Round({ id }: { id: string }) {
  const router = useRouter();
  const load = useCallback(async () => {
    const round = await api.getAiRound(id);
    if (round.status === "finished")
      router.replace("/ai-rounds/" + id + "/report");
    return { round, received: performance.now() };
  }, [id, router]);
  const { data, error, loading, missing, reload } = useApiResource(load);
  if (loading || data?.round.status === "finished")
    return <LoadingState label="Opening round…" />;
  if (!data?.round.files.length)
    return (
      <main>
        <StatePanel
          title={
            missing
              ? "Round not found"
              : error
                ? "Couldn’t open round"
                : "No files available"
          }
          description={error ?? undefined}
          action={
            <div className="space-x-3">
              <Link href="/ai-rounds">All rounds</Link>
              <Button onClick={reload}>Retry</Button>
            </div>
          }
        />
      </main>
    );
  return <Workspace {...data} />;
}
export default function Page() {
  const { id } = useParams<{ id: string }>();
  return (
    <Protected>
      <Round key={id} id={id} />
    </Protected>
  );
}
