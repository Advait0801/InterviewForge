import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CodeWorkspaceEditor } from "@/components/code-workspace-editor";
import type { AiRound } from "@/lib/api";

function fileLanguage(path: string) {
  const name = path.toLowerCase();
  if (name.endsWith(".md")) return "markdown";
  if (name.endsWith(".py")) return "python3";
  if (name.endsWith(".js")) return "javascript";
  return "plaintext";
}

function tree(files: AiRound["files"]) {
  const nodes = new Map<string, boolean>();
  for (const file of files) {
    const pieces = file.path.split("/");
    pieces.forEach((_, i) =>
      nodes.set(pieces.slice(0, i + 1).join("/"), i < pieces.length - 1),
    );
  }
  return Array.from(nodes, ([path, folder]) => ({
    path,
    folder,
    pieces: path.split("/"),
  })).sort((a, b) => a.path.localeCompare(b.path));
}
function move(e: KeyboardEvent, role: string, index: number) {
  e.preventDefault();
  const entries = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
    '[role="' + role + '"]',
  );
  if (entries) entries[(index + entries.length) % entries.length]?.focus();
}
export function Files({
  round,
  drafts,
  locked,
  edit,
}: {
  round: AiRound;
  drafts: Map<string, string>;
  locked: boolean;
  edit: (path: string, value: string) => void;
}) {
  const initial =
    round.files.find((f) => f.path === "README.md") ?? round.files[0];
  const [current, setCurrent] = useState(initial.path);
  const [focus, setFocus] = useState(initial.path);
  const [tabs, setTabs] = useState([initial.path]);
  const [closed, collapse] = useState<string[]>([]);
  const nodes = tree(round.files).filter(
    (n) => !closed.some((p) => n.path.startsWith(p + "/")),
  );
  const file = round.files.find((f) => f.path === current)!;
  const prefix = round.id + "/";
  const readOnly = !file.editable || locked;
  const language = fileLanguage(current);
  const shortcut = /Mac/i.test(navigator.platform) ? "Ctrl+Shift+M" : "Ctrl+M";
  const tabList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabList.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current]);
  const mark = (path: string) =>
    drafts.has(path) ? (
      <span aria-label="Unsaved changes" role="img">
        {" "}
        ●
      </span>
    ) : null;
  function open(path: string) {
    setCurrent(path);
    if (!tabs.includes(path)) setTabs([...tabs, path]);
  }
  return (
    <>
      <div
        role="tree"
        aria-label="Project files"
        className="max-h-36 shrink-0 overflow-auto border-b border-border p-2 font-mono text-xs xl:max-h-none xl:w-44 xl:border-r xl:border-b-0"
      >
        {nodes.map(({ folder, path, pieces }, i) => {
          const expanded = !closed.includes(path);
          function toggle() {
            collapse(
              expanded ? [...closed, path] : closed.filter((p) => p !== path),
            );
          }
          return (
            <button
              key={path}
              role="treeitem"
              aria-level={pieces.length}
              aria-expanded={folder ? expanded : undefined}
              aria-selected={folder ? undefined : path === current}
              className="block w-full rounded py-1 text-left hover:bg-surface-hover aria-selected:bg-primary/10 aria-selected:text-primary"
              style={{ paddingLeft: pieces.length * 12 }}
              tabIndex={focus === path ? 0 : -1}
              onFocus={() => setFocus(path)}
              onClick={() => (folder ? toggle() : open(path))}
              onKeyDown={(e) => {
                const go = (index: number) => move(e, "treeitem", index);
                if (e.key === "Home") go(0);
                if (e.key === "End") go(-1);
                if (e.key === "ArrowDown")
                  go(Math.min(nodes.length - 1, i + 1));
                if (e.key === "ArrowUp") go(Math.max(0, i - 1));
                if (e.key === "ArrowRight" && folder) {
                  e.preventDefault();
                  if (expanded) go(i + 1);
                  else toggle();
                }
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  if (folder && expanded) toggle();
                  else if (pieces.length > 1)
                    go(
                      nodes.findIndex(
                        (n) => n.path === pieces.slice(0, -1).join("/"),
                      ),
                    );
                }
              }}
            >
              {folder ? (expanded ? "▾ " : "▸ ") : ""}
              {pieces.at(-1)}
              {mark(path)}
            </button>
          );
        })}
      </div>
      <div className="contents xl:flex xl:min-w-0 xl:flex-1 xl:flex-col">
        <div
          ref={tabList}
          role="tablist"
          aria-label="Open files"
          className="flex shrink-0 overflow-x-auto border-b border-border"
        >
          {tabs.map((path, i) => (
            <button
              role="tab"
              id={"file-" + i}
              key={path}
              aria-controls="file-panel"
              aria-selected={current === path}
              tabIndex={current === path ? 0 : -1}
              onClick={() => open(path)}
              onFocus={() => open(path)}
              className="shrink-0 border-b-2 border-transparent p-2 font-mono text-xs aria-selected:border-primary aria-selected:text-primary"
              onKeyDown={(e) => {
                if (e.key === "Home") move(e, "tab", 0);
                if (e.key === "End") move(e, "tab", -1);
                if (e.key === "ArrowLeft") move(e, "tab", i - 1);
                if (e.key === "ArrowRight") move(e, "tab", i + 1);
              }}
            >
              {path}
              {mark(path)}
            </button>
          ))}
        </div>
        <div
          id="file-panel"
          role="tabpanel"
          aria-labelledby={"file-" + tabs.indexOf(current)}
          className="flex min-h-48 flex-1 flex-col"
        >
          <p className="p-2 text-xs text-text-secondary">
            {readOnly ? (
              "Read-only · Press Tab to leave the editor."
            ) : (
              <>
                Editable · Tab indents, Shift+Tab outdents. Press{" "}
                <kbd>{shortcut}</kbd> to toggle Tab between indentation and
                moving focus.
              </>
            )}
          </p>
          <CodeWorkspaceEditor
            language={language}
            path={prefix + current}
            label={current + (readOnly ? " read-only" : " editor")}
            tabSize={language === "javascript" ? 2 : 4}
            value={drafts.get(current) ?? file.content}
            readOnly={readOnly}
            onChange={(value, modelPath) => {
              if (modelPath.startsWith(prefix))
                edit(modelPath.slice(prefix.length), value);
            }}
          />
        </div>
      </div>
    </>
  );
}
