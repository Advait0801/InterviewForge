import { transferableAbortController } from "node:util";
import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
} from "@testing-library/react";
import { vi, it, beforeEach, afterEach, expect } from "vitest";
import type { AiRound } from "@/lib/api";
import { RoundSession } from "./session";
import { Workspace } from "./workspace";
import { Reply } from "./markdown";
import RoundPage from "@/app/ai-rounds/[id]/page";
import ReportPage from "@/app/ai-rounds/[id]/report/page";
import LobbyPage from "@/app/ai-rounds/page";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ id: "sample" }),
}));
vi.mock("@/components/layout/page-shell", () => ({
  PageShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("@/components/code-workspace-editor", () => ({
  CodeWorkspaceEditor: ({
    value,
    onChange,
    path,
    readOnly,
    label,
  }: {
    value: string;
    onChange: (s: string, path: string) => void;
    path: string;
    readOnly: boolean;
    label: string;
  }) => (
    <textarea
      aria-label={label}
      value={value}
      readOnly={readOnly}
      onChange={(e) => onChange(e.target.value, path)}
    />
  ),
}));
const at = "2020-01-01T00:00:00Z";
const project = { slug: "paper-kites", title: "Paper kites" };
const file = { path: "src/kite.js", content: "blue", editable: true };
const round: AiRound = {
  id: "sample",
  project,
  status: "active",
  startedAt: at,
  endsAt: at,
  finishedAt: null,
  finishReason: null,
  score: null,
  scoring: null,
  language: "javascript",
  disclosure: "Read carefully",
  remainingMs: 1800000,
  revision: 7,
  currentPart: "color",
  parts: [
    { id: "color", title: "Colors", brief: "Choose a color", startedAt: at },
    { id: "shape", title: "Shapes", brief: null, startedAt: null },
  ],
  files: [file, { path: "README.md", editable: false, content: "Kites" }],
  messages: [],
  lastRun: null,
  chat: { busy: false, closed: null },
};
const question = {
  id: "q",
  role: "user",
  part: "color",
  content: "What colors?",
  at,
};
const reply = { ...question, id: "r", role: "assistant", content: "**Green**" };
const run = {
  id: "abc",
  revision: 8,
  at,
  passed: false,
  stopped: "time_limit",
  tests: [
    {
      name: "checks/kite.test.js > palette > dark green",
      part: "color",
      passed: false,
      error: "missing",
      output: "sample output",
    },
  ],
};
const fetcher = vi.fn<(request: Request) => Promise<Response>>();
const json = (body: unknown, status = 200) => Response.json(body, { status });
const paths = () =>
  fetcher.mock.calls.map(([req]) =>
    new URL(req.url).pathname.split("/").at(-1),
  );
const frame = (event: { type: string } & Record<string, unknown>) =>
  "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n";
const done = () =>
  new Response(frame({ type: "done", result: { question, reply } }), {
    headers: { "Content-Type": "text/event-stream" },
  });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const draft = () => screen.getByLabelText("Message the assistant");
function send() {
  fireEvent.change(draft(), { target: { value: question.content } });
  click("Send");
}
function show(data = round) {
  return render(<Workspace round={data} received={performance.now()} />);
}
beforeEach(() => {
  localStorage.setItem("if-token", "test");
  vi.stubGlobal(
    "AbortController",
    class {
      constructor() {
        return transferableAbortController();
      }
    },
  );
  vi.stubGlobal("fetch", fetcher.mockReset());
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const actions = [
  ["Run", "runs"],
  ["Send", "stream"],
  ["Next", "next-part"],
  ["Finish", "finish"],
] as const;
it.each(actions)(
  "%s waits for the save before posting to %s",
  async (action, path) => {
    const session = new RoundSession(round, 0, vi.fn());
    session.edit(file.path, "orange");
    let release!: (r: Response) => void;
    fetcher
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      )
      .mockResolvedValueOnce(
        action === "Send" ? done() : json({ ...round, run }),
      );
    const request = session.act(action, "What colors?");
    await vi.waitFor(() => expect(paths()).toEqual(["files"]));
    release(json({ revision: 8 }));
    expect(await request).toBe(true);
    expect(paths()).toEqual(["files", path]);
    expect(await fetcher.mock.calls[0][0].json()).toEqual({
      baseRevision: 7,
      files: [{ path: file.path, content: "orange" }],
    });
    if (action === "Next")
      expect(await fetcher.mock.calls[1][0].json()).toEqual({ from: "color" });
    session.dispose();
  },
);
it.each(actions)("%s stops on save failure", async (action) => {
  const session = new RoundSession(round, 0, vi.fn());
  session.edit(file.path, "orange");
  fetcher.mockResolvedValueOnce(json({ error: "Offline" }, 503));
  expect(await session.act(action, "What colors?")).toBe(false);
  expect(paths()).toEqual(["files"]);
  expect(session.snapshot().saveError).toBe("Offline");
  expect(session.snapshot().drafts.get(file.path)).toBe("orange");
  session.dispose();
});
it("keeps typing through a save and sends it against the new revision", async () => {
  const session = new RoundSession(round, 0, vi.fn());
  let release!: (r: Response) => void;
  fetcher
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    )
    .mockResolvedValueOnce(json({ revision: 9 }));
  session.edit(file.path, "red");
  const pending = session.save();
  session.edit(file.path, "pink");
  const flush = session.save(true);
  await vi.waitFor(() => expect(paths()).toEqual(["files"]));
  release(json({ revision: 8 }));
  await pending;
  expect(session.snapshot().drafts.get(file.path)).toBe("pink");
  await flush;
  expect(await fetcher.mock.calls[1][0].json()).toEqual({
    baseRevision: 8,
    files: [{ path: file.path, content: "pink" }],
  });
  expect(session.snapshot().drafts.size).toBe(0);
  session.dispose();
});
it.each(["mine", "other"] as const)(
  "resolves stale revisions only by choice: %s",
  async (choice) => {
    const session = new RoundSession(round, 0, vi.fn());
    fetcher
      .mockResolvedValueOnce(
        json({ error: "Changed", code: "stale_revision" }, 409),
      )
      .mockResolvedValueOnce(
        json({ ...round, revision: 12, files: [{ ...file, content: "red" }] }),
      )
      .mockResolvedValueOnce(json({ revision: 13 }));
    session.edit(file.path, "pink");
    await session.save();
    expect(session.snapshot().conflict).toBe(true);
    expect(session.snapshot().drafts.get(file.path)).toBe("pink");
    await session.refresh(choice);
    expect(session.snapshot().round.files[0].content).toBe(
      choice === "mine" ? "pink" : "red",
    );
    expect(paths()).toEqual(
      choice === "mine" ? ["files", "sample", "files"] : ["files", "sample"],
    );
    if (choice === "mine")
      expect((await fetcher.mock.calls[2][0].json()).baseRevision).toBe(12);
    session.dispose();
  },
);
it.each(["Next part", "Finish"])(
  "guards a double click on %s",
  async (label) => {
    fetcher.mockResolvedValueOnce(json(round));
    show();
    const target = screen.getByRole("button", { name: label });
    fireEvent.click(target);
    fireEvent.click(target);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  },
);
it("uses elapsed performance time, locks, saves and finishes even with a wrong system clock", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2099-01-01"));
  fetcher
    .mockResolvedValueOnce(json({ revision: 8 }))
    .mockResolvedValueOnce(json(round));
  show({ ...round, remainingMs: 2000 });
  fireEvent.click(screen.getByRole("treeitem", { name: "kite.js" }));
  const editor = screen.getByLabelText("src/kite.js editor");
  fireEvent.change(editor, { target: { value: "green" } });
  vi.setSystemTime(new Date("1970-01-01"));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("timer")).toHaveTextContent("00:01");
  expect(paths()).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(editor).toHaveAttribute("readonly");
  expect(paths()).toEqual(["files", "finish"]);
  expect(router.replace).toHaveBeenCalledWith("/ai-rounds/sample/report");
});
it("delays autosave after edits, flushes on hide and refreshes on return", async () => {
  vi.useFakeTimers();
  fetcher
    .mockResolvedValueOnce(json({ revision: 8 }))
    .mockResolvedValueOnce(json({ revision: 9 }))
    .mockResolvedValueOnce(json({ ...round, revision: 9 }));
  show();
  fireEvent.click(screen.getByRole("treeitem", { name: "kite.js" }));
  const editor = screen.getByLabelText("src/kite.js editor");
  fireEvent.change(editor, { target: { value: "gold" } });
  await act(() => vi.advanceTimersByTimeAsync(3900));
  expect(paths()).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(100));
  fireEvent.change(editor, { target: { value: "green" } });
  vi.spyOn(document, "hidden", "get")
    .mockReturnValueOnce(true)
    .mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(paths()).toEqual(["files", "files", "sample"]);
});
it("streams a partial fenced block with its filename and replaces it with stored messages", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  fetcher.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          stream = c;
        },
      }),
    ),
  );
  show();
  send();
  expect(screen.getByText(/Reading your project/)).toBeVisible();
  const push = (s: string) => stream.enqueue(new TextEncoder().encode(s));
  push(frame({ type: "delta", text: "~~~js filename=kite.js\npaint(" }));
  expect(await screen.findByText("paint(")).toBeVisible();
  expect(screen.getByText("kite.js", { selector: "span" })).toBeVisible();
  expect(screen.getByText("Copy")).toBeVisible();
  push(frame({ type: "done", result: { question, reply } }));
  expect(await screen.findByText("Green")).toBeVisible();
  expect(screen.queryByText("paint(")).toBeNull();
  expect(draft()).toHaveValue("");
});
it.each(["Stop", "error", "disconnect", "busy", "limit"])(
  "restores an unstored message after %s",
  async (scenario) => {
    const response =
      scenario === "busy"
        ? json({ code: "chat_busy" }, 409)
        : scenario === "limit"
          ? json({ error: "Slow down", retryAfterSeconds: 17 }, 429)
          : scenario === "Stop"
            ? new Response(new ReadableStream())
            : new Response(
                scenario === "error"
                  ? frame({
                      type: "error",
                      error: "Try again",
                      status: 500,
                      retryable: true,
                    })
                  : "",
              );
    fetcher.mockResolvedValueOnce(response);
    show();
    send();
    if (scenario === "Stop") {
      await waitFor(() => expect(fetcher).toHaveBeenCalled());
      click("Stop");
    }
    expect(await screen.findByLabelText("Message the assistant")).toHaveValue(
      question.content,
    );
    if (scenario === "busy")
      expect(screen.getByText(/Another tab/)).toBeVisible();
    if (scenario === "limit")
      expect(screen.getByText(/17 seconds/)).toBeVisible();
  },
);
it("polls a busy tab until closed", async () => {
  vi.useFakeTimers();
  fetcher.mockResolvedValueOnce(
    json({ ...round, chat: { busy: false, closed: "budget_used" } }),
  );
  show({ ...round, chat: { busy: true, closed: null } });
  expect(screen.getByText(/Another tab/)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3500));
  expect(screen.getByText(/continues without/)).toBeVisible();
  expect(screen.queryByLabelText("Message the assistant")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(7000));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("blocks images, raw HTML and unsafe URLs", () => {
  const { container } = render(
    <Reply
      text={
        '<iframe src="https://example.com"></iframe>\n\n![alt](https://example.com/x) [safe](https://example.com) [bad](javascript:alert)'
      }
    />,
  );
  expect(container.querySelector("iframe,img,[href^='javascript']")).toBeNull();
  expect(screen.getByText("safe")).toHaveAttribute("target", "_blank");
  expect(screen.getByText("safe")).toHaveAttribute("rel", "noreferrer");
});
it("restores part, tests, messages and saved files on a mid-round load", async () => {
  fetcher.mockResolvedValueOnce(
    json({
      ...round,
      files: [{ ...file, content: "gold" }, round.files[1]],
      currentPart: "shape",
      parts: [round.parts[0], { ...round.parts[1], brief: "Choose a shape" }],
      lastRun: run,
      messages: [question, reply],
    }),
  );
  render(<RoundPage />);
  expect(await screen.findByText("Choose a shape")).toBeVisible();
  expect(screen.getByDisplayValue("Kites")).toHaveAttribute("readonly");
  expect(screen.getByText("Green")).toBeVisible();
  expect(screen.getByText(/Run cut short/)).toBeVisible();
  fireEvent.click(screen.getByRole("treeitem", { name: "kite.js" }));
  expect(screen.getByDisplayValue("gold")).toBeVisible();
});
const partial = {
  ...round,
  status: "finished",
  scoring: "grading",
  points: 18,
  outOf: 80,
  categories: [
    {
      id: "communication",
      title: "Communication",
      points: null,
      max: 20,
      counted: false,
      note: "No evidence",
      items: [],
    },
  ],
  assistantMistakes: [],
};
const replay = { events: [], changedFiles: [], durationSeconds: 90 };
it("polls partial points, retries failed grading and stops after the final result", async () => {
  vi.useFakeTimers();
  const failed = {
    ...partial,
    scoring: "grading_failed",
    canRetryGrading: true,
  };
  fetcher
    .mockResolvedValueOnce(json(partial))
    .mockResolvedValueOnce(json(replay))
    .mockResolvedValueOnce(json(failed))
    .mockResolvedValueOnce(json(partial))
    .mockResolvedValueOnce(json({ ...partial, score: 75, scoring: "done" }));
  await act(async () => {
    render(<ReportPage />);
  });
  expect(screen.getByText("18 points so far")).toBeVisible();
  expect(screen.getByText("Not counted")).toBeVisible();
  expect(screen.getByText("No evidence")).toBeVisible();
  expect(screen.getByText(/no planted mistake/)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText("18 points so far")).toBeVisible();
  await act(async () => click("Retry"));
  await act(() => vi.advanceTimersByTimeAsync(9000));
  expect(screen.getByText("75 / 100")).toBeVisible();
  expect(screen.getByText(/what could be judged/)).toBeVisible();
  expect(paths()).toEqual(["report", "replay", "report", "retry", "report"]);
});
it("shows every assistant outcome, evidence and final file", async () => {
  const assistantMistakes = [
    "rejected",
    "fixed",
    "shipped",
    "not_counted",
    null,
  ].map((outcome, i) => ({
    part: "color",
    description: "Sample " + i,
    reason: "Palette",
    outcome,
    offsetSeconds: i,
  }));
  fetcher
    .mockResolvedValueOnce(
      json({
        ...partial,
        assistantMistakes,
        categories: [
          {
            ...partial.categories[0],
            counted: true,
            points: 12,
            items: [
              {
                label: "Explanation",
                points: 12,
                max: 20,
                reason: "Specific",
                quote: "Try gold",
              },
            ],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(json({ ...replay, changedFiles: [file] }));
  render(<ReportPage />);
  for (const label of [
    "You didn't use it",
    "You used it, then fixed it",
    "It's in your final code",
    "Not counted",
    "Still being checked",
    "Specific",
    "Try gold",
    file.path,
  ])
    expect(await screen.findByText(label)).toBeVisible();
});
it("links back from an active report", async () => {
  fetcher.mockImplementation(async () => json({ code: "round_active" }, 409));
  render(<ReportPage />);
  expect(await screen.findByText("Continue round")).toHaveAttribute(
    "href",
    "/ai-rounds/sample",
  );
});
it.each(["round_active", "round_limit"])(
  "discloses before starting and handles %s",
  async (code) => {
    const catalog = {
      disclosure: "Check the wind",
      projects: [
        {
          ...project,
          durationMinutes: 60,
          language: "javascript",
          parts: round.parts,
        },
      ],
    };
    fetcher
      .mockResolvedValueOnce(json(catalog))
      .mockResolvedValueOnce(json({ rounds: [] }))
      .mockResolvedValueOnce(
        json(
          { code, error: "Try again tomorrow" },
          code === "round_limit" ? 429 : 409,
        ),
      )
      .mockResolvedValueOnce(json(catalog))
      .mockResolvedValueOnce(json({ rounds: [round] }));
    render(<LobbyPage />);
    expect(await screen.findByText("Check the wind")).toBeVisible();
    click("Start Paper kites");
    expect(
      await screen.findByText(
        code === "round_limit" ? "Try again tomorrow" : "Continue",
      ),
    ).toBeVisible();
  },
);

it.each(["time_up", "round_finished"])(
  "locks and finishes after %s during a run",
  async (code) => {
    fetcher
      .mockResolvedValueOnce(json({ code }, 409))
      .mockResolvedValueOnce(json(round));
    show();
    click("Run");
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/ai-rounds/sample/report"),
    );
    expect(paths()).toEqual(["runs", "finish"]);
    expect(screen.getByText(/Time’s up/)).toBeVisible();
  },
);

it("announces each clock warning once, then clears it", async () => {
  vi.useFakeTimers();
  show({ ...round, remainingMs: 601000 });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("alert")).toHaveTextContent(/Ten minutes/);
  await act(() => vi.advanceTimersByTimeAsync(12000));
  expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  await act(() => vi.advanceTimersByTimeAsync(468000));
  expect(screen.getByRole("alert")).toHaveTextContent(/Two minutes/);
});

it("warns before unloading a dirty editor and keeps the draft across pane switches", () => {
  show();
  fireEvent.click(screen.getByRole("treeitem", { name: "kite.js" }));
  fireEvent.change(screen.getByLabelText("src/kite.js editor"), {
    target: { value: "gold" },
  });
  click("Chat");
  fireEvent.change(draft(), { target: { value: "kites" } });
  click("Editor");
  expect(screen.getByDisplayValue("gold")).toBeInTheDocument();
  click("Chat");
  expect(draft()).toHaveValue("kites");
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
});

it.each(["assistant_budget_used", "message_limit"])(
  "closes chat after %s",
  async (code) => {
    fetcher.mockResolvedValueOnce(json({ code }, 409));
    show();
    send();
    expect(await screen.findByText(/continues without/)).toBeVisible();
    expect(screen.queryByLabelText("Message the assistant")).toBeNull();
  },
);

it("reloads a changed part without advancing it twice", async () => {
  fetcher
    .mockResolvedValueOnce(json({ code: "part_changed" }, 409))
    .mockResolvedValueOnce(
      json({
        ...round,
        currentPart: "shape",
        parts: [round.parts[0], { ...round.parts[1], brief: "Choose a shape" }],
      }),
    );
  show();
  click("Next part");
  expect(await screen.findByText("Choose a shape")).toBeVisible();
  expect(screen.queryByText("Next part")).toBeNull();
  expect(paths()).toEqual(["next-part", "sample"]);
});

it("names parts in feedback and replay and describes each mistake event", async () => {
  const part = "1-color";
  const entry = {
    part,
    offsetSeconds: 4,
    description: "Sample",
    reason: "Palette",
    outcome: "fixed",
  };
  const item = { part, points: 1, max: 1, reason: "Specific", quote: null };
  fetcher
    .mockResolvedValueOnce(
      json({
        ...partial,
        assistantMistakes: [entry],
        categories: [
          {
            ...partial.categories[0],
            counted: true,
            points: 2,
            items: [
              { ...item, label: "Choose a color" },
              { ...item, label: "Part 1 · Check the ribbon" },
            ],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      json({
        ...replay,
        events: [
          { ...entry, type: "part_started", title: "Choose a color" },
          { ...entry, type: "message", role: "user", text: "What colors?" },
          ...["mistake_given", "mistake_used", "mistake_removed"].map(
            (type) => ({ ...entry, type }),
          ),
        ],
      }),
    );
  render(<ReportPage />);
  expect(await screen.findByText("00:04 · Part 1")).toBeVisible();
  expect(screen.getByText("Part 1 · Choose a color · 1 / 1")).toBeVisible();
  expect(screen.getByText("Part 1 · Check the ribbon · 1 / 1")).toBeVisible();
  expect(screen.getByText("You · Part 1")).toBeVisible();
  for (const wording of [
    "The assistant gave you a mistake",
    "You used it",
    "You removed it",
  ])
    expect(screen.getByText(wording + " · Part 1")).toBeVisible();
  expect(document.body).not.toHaveTextContent(part);
});
