import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Reply } from "./markdown";
import type { RoundSession } from "./session";

export function Chat({
  session,
  state,
}: {
  session: RoundSession;
  state: ReturnType<RoundSession["snapshot"]>;
}) {
  const { round, question, reply, action, expired, chatError } = state;
  const [draft, set] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const sending = action === "Send";
  useLayoutEffect(() => {
    if (sending) stop.current?.focus();
  }, [sending]);
  useLayoutEffect(() => {
    const box = scroll.current;
    if (box && follow.current) box.scrollTop = box.scrollHeight;
  }, [round.messages, question, reply]);
  return (
    <>
      <h2 className="border-b border-border p-3 font-semibold">AI assistant</h2>
      <div
        tabIndex={0}
        ref={scroll}
        onScroll={(e) => {
          const box = e.currentTarget;
          follow.current =
            box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        }}
        className="min-h-24 flex-1 space-y-4 overflow-auto p-3"
      >
        {!round.messages.length && !sending && (
          <p className="text-text-secondary">
            Ask about your project. The assistant can read your saved files. You
            decide what to change.
          </p>
        )}
        {round.messages.map((m) =>
          m.role === "user" ? (
            <p
              className="rounded-xl bg-primary/10 p-3 whitespace-pre-wrap"
              key={m.id}
            >
              {m.content}
            </p>
          ) : (
            <Reply key={m.id} text={m.content} />
          ),
        )}
        {sending && (
          <>
            <p className="rounded-xl bg-primary/10 p-3 whitespace-pre-wrap">
              {question}
            </p>
            {reply ? (
              <Reply text={reply} />
            ) : (
              <p role="status">Reading your project…</p>
            )}
          </>
        )}
      </div>
      <div className="border-t border-border p-3">
        {chatError && (
          <p role="alert" className="text-error">
            {chatError}
          </p>
        )}
        {round.chat.closed ? (
          <p role="status">
            Chat is closed. The round continues without the assistant.
          </p>
        ) : sending ? (
          <Button ref={stop} variant="ghost" onClick={() => session.stop()}>
            Stop
          </Button>
        ) : (
          <>
            {round.chat.busy && (
              <p role="status">Another tab is getting a reply.</p>
            )}
            <textarea
              ref={input}
              aria-label="Message the assistant"
              placeholder="Ask the assistant…"
              maxLength={8000}
              className="w-full rounded-lg border border-border bg-background p-2"
              rows={3}
              value={draft}
              disabled={expired}
              onChange={(e) => set(e.target.value)}
            />
            <div className="mt-2 flex items-center justify-end gap-3">
              {draft.length >= 7000 && <span>{draft.length} / 8000</span>}
              <Button
                size="sm"
                disabled={
                  expired || !!action || round.chat.busy || !draft.trim()
                }
                onClick={async () => {
                  if (await session.act("Send", draft)) set("");
                  requestAnimationFrame(() => {
                    if (document.activeElement === document.body)
                      input.current?.focus();
                  });
                }}
              >
                Send
              </Button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
