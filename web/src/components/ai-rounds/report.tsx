import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { offsetLabel } from "@/components/interview/replay-timeline";
import type { AiReport, AiReplay } from "@/lib/api";
import { Reply } from "./markdown";

const mistakeEvents = {
  mistake_given: "The assistant gave you a mistake",
  mistake_used: "You used it",
  mistake_removed: "You removed it",
};

function partLabel(id: string) {
  const number = id.match(/^([0-9]+)(?:-|$)/)?.[1];
  if (number) return "Part " + number;
  return id
    .replace(/[-_]/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

function itemLabel(part: string | null, label: string) {
  if (!part) return label;
  const prefix = partLabel(part);
  return label.toLowerCase().includes(prefix.toLowerCase())
    ? label
    : prefix + " · " + label;
}

const outcomes = {
  rejected: "You didn't use it",
  fixed: "You used it, then fixed it",
  shipped: "It's in your final code",
  not_counted: "Not counted",
};
export function Score({
  report,
  retry,
  retrying,
}: {
  report: AiReport;
  retry: () => void;
  retrying: boolean;
}) {
  const { scoring, score, categories, assistantMistakes, outOf, points } =
    report;
  return (
    <>
      <Card className="space-y-2">
        {score !== null ? (
          <p className="text-3xl font-bold">{score} / 100</p>
        ) : (
          points !== null && (
            <p className="text-xl font-bold">{points} points so far</p>
          )
        )}
        <div role="status">
          {scoring === "running_tests" && "Running tests…"}
          {scoring === "grading" && "The rest is still being graded."}
          {scoring === "grading_failed" && (
            <>
              <p>Grading failed. Your test points are preserved.</p>
              {report.canRetryGrading && (
                <Button className="mt-3" onClick={retry} loading={retrying}>
                  Retry
                </Button>
              )}
            </>
          )}
        </div>
        {outOf !== null && outOf < 100 && (
          <p>
            The score was worked out from what could be judged ({outOf} possible
            points).
          </p>
        )}
      </Card>
      <section className="space-y-3">
        <h2 className="text-2xl font-bold">What the assistant got wrong</h2>
        {assistantMistakes.length ? (
          assistantMistakes.map((m, i) => (
            <Card key={i} className="space-y-2 border-l-4 border-l-primary">
              <p className="text-sm text-text-secondary">
                {offsetLabel(m.offsetSeconds)} · {partLabel(m.part)}
              </p>
              <h3 className="text-lg font-semibold">
                {m.outcome === null
                  ? "Still being checked"
                  : outcomes[m.outcome]}
              </h3>
              <p>{m.description}</p>
              <p className="text-text-secondary">{m.reason}</p>
            </Card>
          ))
        ) : (
          <p>The assistant made no planted mistake in this round.</p>
        )}
      </section>
      {categories.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-2xl font-bold">Score breakdown</h2>
          {categories.map((c) => (
            <Card key={c.id} className="space-y-3">
              <h3 className="flex flex-wrap justify-between gap-2 text-lg font-semibold">
                {c.title}
                <span className="text-primary">
                  {!c.counted
                    ? "Not counted"
                    : c.points === null
                      ? "Pending"
                      : c.points + " / " + c.max}
                </span>
              </h3>
              {c.note && <p>{c.note}</p>}
              {c.items.map((item, i) => (
                <div key={i} className="space-y-1 border-t border-border pt-3">
                  <h4 className="font-semibold">
                    {itemLabel(item.part, item.label)}
                    {c.counted && " · " + item.points + " / " + item.max}
                  </h4>
                  <p className="text-text-secondary">{item.reason}</p>
                  {item.quote && (
                    <blockquote className="border-l-2 border-primary pl-3 whitespace-pre-wrap">
                      {item.quote}
                    </blockquote>
                  )}
                </div>
              ))}
            </Card>
          ))}
        </section>
      )}
    </>
  );
}

type Event = AiReplay["events"][number];
function EventBody({ event }: { event: Event }) {
  switch (event.type) {
    case "part_started":
      return <strong>{event.title}</strong>;
    case "finished":
      return (
        <strong>
          {event.reason === "time_up" ? "Time ran out" : "Round finished"}
        </strong>
      );
    case "message":
      return (
        <>
          <strong>
            {event.role === "user" ? "You" : "Assistant"} ·{" "}
            {partLabel(event.part)}
          </strong>
          {event.role === "assistant" ? (
            <Reply text={event.text} />
          ) : (
            <p className="whitespace-pre-wrap">{event.text}</p>
          )}
        </>
      );
    case "run":
      return (
        <>
          <strong>
            Tests · {event.passed}/{event.total} passed
          </strong>
          {event.stopped !== "done" && " · Run cut short"}
          {event.failing.map((name) => (
            <p key={name}>{name}</p>
          ))}
        </>
      );
    default:
      return (
        <>
          <strong>
            {mistakeEvents[event.type]} · {partLabel(event.part)}
          </strong>
          <p>{event.description}</p>
        </>
      );
  }
}
const filters = {
  All: () => true,
  Chat: (e: Event) => e.type === "message",
  "Test runs": (e: Event) => e.type === "run",
  Mistakes: (e: Event) => e.type.startsWith("mistake_"),
};
export function Replay({ replay }: { replay: AiReplay }) {
  const [filter, set] = useState<keyof typeof filters>("All");
  const events = replay.events.filter(filters[filter]);
  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold">
        Replay · {offsetLabel(replay.durationSeconds)}
      </h2>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((name) => (
          <Button
            key={name}
            size="sm"
            variant={name === filter ? "primary" : "ghost"}
            aria-pressed={name === filter}
            onClick={() => set(name)}
          >
            {name}
          </Button>
        ))}
      </div>
      {events.length ? (
        <ol className="space-y-4 border-l-2 border-border pl-4">
          {events.map((event, i) => (
            <li
              key={filter + i}
              className="grid gap-1 sm:grid-cols-[4rem_minmax(0,1fr)]"
            >
              <span className="font-mono text-primary">
                {offsetLabel(event.offsetSeconds)}
              </span>
              <div className="min-w-0">
                <EventBody event={event} />
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p>No matching events.</p>
      )}
      <h3 className="text-xl font-semibold">Final files</h3>
      {replay.changedFiles.length ? (
        replay.changedFiles.map((f) => (
          <details
            key={f.path}
            className="rounded-xl border border-border bg-surface p-3"
          >
            <summary className="cursor-pointer font-mono">{f.path}</summary>
            <pre tabIndex={0} className="mt-2 max-h-96 overflow-auto text-sm">
              {f.content}
            </pre>
          </details>
        ))
      ) : (
        <p>No files changed.</p>
      )}
    </section>
  );
}
