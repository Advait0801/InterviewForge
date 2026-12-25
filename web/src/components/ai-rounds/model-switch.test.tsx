import { useEffect, useRef } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AiRound } from "@/lib/api";
import { Files } from "./files";

type Change = (value: string, event: { isFlush: boolean }) => void;
type Props = {
  path: string;
  value?: string;
  defaultValue?: string;
  options: { readOnly: boolean; tabFocusMode?: boolean };
  onChange?: Change;
  onMount: (editor: unknown, monaco: unknown) => void;
};

function fakeEditor() {
  const models = new Map<string, ReturnType<typeof create>>();
  let current: ReturnType<typeof create>;
  let changed = () => {};
  let disposed = () => {};
  let listener: Change | undefined;
  type Action = {
    id: string;
    precondition: string;
    run: (ed: { trigger: (source: string, command: string) => void }) => void;
  };
  let action: Action | undefined;
  function create(path: string, initial: string) {
    let text = initial;
    return {
      uri: { path: decodeURIComponent(new URL(path, "file:///").pathname) },
      getValue: () => text,
      setValue(value: string) {
        text = value;
        listener?.(value, { isFlush: true });
      },
      type(value: string) {
        text = value;
        listener?.(value, { isFlush: false });
      },
      dispose: () => models.delete(path),
    };
  }
  return {
    getModel: () => current,
    layout: vi.fn(),
    addAction(descriptor: Action) {
      action = descriptor;
      return {
        dispose: () => {
          action = undefined;
        },
      };
    },
    getAction(id: string) {
      if (action?.id !== id) return null;
      return {
        run() {
          if (action?.precondition === "editorTabMovesFocus" && tabMovesFocus) {
            action.run({
              trigger: (_, command) => {
                if (command === "editor.action.toggleTabFocusMode")
                  tabMovesFocus = !tabMovesFocus;
              },
            });
          }
        },
      };
    },
    onDidChangeModel(fn: () => void) {
      changed = fn;
    },
    onDidDispose(fn: () => void) {
      disposed = fn;
    },
    dispose() {
      disposed();
    },
    switchTo(path: string, initial: string) {
      if (current && current === models.get(path)) return;
      current = models.get(path) ?? create(path, initial);
      models.set(path, current);
      changed();
    },
    listen(fn?: Change) {
      listener = fn;
    },
  };
}

let editor: ReturnType<typeof fakeEditor>;
let tabMovesFocus = false;
function FakeMonaco({
  path,
  value,
  defaultValue,
  options,
  onChange,
  onMount,
}: Props) {
  const instance = useRef<ReturnType<typeof fakeEditor> | null>(null);
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const mounted = (instance.current ??= fakeEditor());
    editor = mounted;
    mounted.switchTo(path, defaultValue ?? value ?? "");
    if (options.tabFocusMode !== undefined)
      tabMovesFocus = options.tabFocusMode;
    // Like @monaco-editor/react 4.7: only a changed value runs the value
    // effect. Read-only setValue fires through the previous subscription.
    if (value !== undefined && value !== previous.current) {
      if (!options.readOnly) mounted.listen(undefined);
      mounted.getModel().setValue(value);
    }
    previous.current = value;
    mounted.listen(onChange);
  }, [path, value, defaultValue, options, onChange]);
  const mount = useRef(onMount);
  useEffect(() => {
    const mounted = instance.current!;
    mount.current(mounted, { editor: { setTheme: vi.fn() } });
    return () => mounted.dispose();
  }, []);
  return <div />;
}
vi.mock("@monaco-editor/react", () => ({ default: FakeMonaco }));
vi.mock("@/components/ui/theme-provider", () => ({
  useTheme: () => ({ theme: "light" }),
}));

const files = [
  { path: "README.md", content: "Paper kites", editable: false },
  { path: "src/frame.py", content: "bamboo", editable: true },
  { path: "src/tail.py", content: "ribbon", editable: true },
  { path: "guide.md", content: "Instructions", editable: false },
];
const round = { id: "paper", language: "python3", files } as AiRound;
function open(name: string) {
  fireEvent.click(screen.getByRole("treeitem", { name }));
}

it("never credits a read-only model's setValue to the previous editable file", () => {
  const edit = vi.fn();
  render(<Files round={round} drafts={new Map()} edit={edit} locked={false} />);
  open("frame.py");
  open("README.md");
  expect(edit).not.toHaveBeenCalled();
});

it("does not leave Tab in focus mode after unmounting a read-only file", () => {
  tabMovesFocus = false;
  const view = render(
    <Files round={round} drafts={new Map()} edit={vi.fn()} locked={false} />,
  );
  view.unmount();
  expect(tabMovesFocus).toBe(false);
});

it("reconciles cached models even when switching between equal values and locking", () => {
  const edit = vi.fn();
  const show = (files: AiRound["files"], locked = false) => (
    <Files
      round={{ ...round, files }}
      drafts={new Map()}
      edit={edit}
      locked={locked}
    />
  );
  const view = render(show(files));
  open("frame.py");
  open("tail.py");
  const other = files.map((f) =>
    f.editable ? { ...f, content: "shared" } : f,
  );
  view.rerender(show(other, true));
  expect(editor.getModel().getValue()).toBe("shared");
  open("frame.py");
  expect(editor.getModel().getValue()).toBe("shared");
  open("guide.md");
  open("README.md");
  view.rerender(show(other));
  open("tail.py");
  expect(editor.getModel().getValue()).toBe("shared");
  expect(edit).not.toHaveBeenCalled();
  act(() => editor.getModel().type("blue"));
  expect(edit).toHaveBeenCalledExactlyOnceWith("src/tail.py", "blue");
});

it("routes edits by the live model before a new listener is installed", () => {
  const edit = vi.fn();
  render(<Files round={round} drafts={new Map()} edit={edit} locked={false} />);
  open("frame.py");
  act(() => {
    editor.switchTo("file:///paper/src/tail.py", "ribbon");
    editor.getModel().setValue("server");
    editor.getModel().type("user");
  });
  expect(edit).toHaveBeenCalledExactlyOnceWith("src/tail.py", "user");
});

it("leaves the keyboard toggle alone across switches and restores it on exit", () => {
  tabMovesFocus = false;
  const view = render(
    <Files round={round} drafts={new Map()} edit={vi.fn()} locked={false} />,
  );
  open("frame.py");
  tabMovesFocus = true;
  open("README.md");
  open("tail.py");
  expect(tabMovesFocus).toBe(true);
  view.unmount();
  expect(tabMovesFocus).toBe(false);
});
