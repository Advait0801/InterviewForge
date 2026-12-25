"use client";

import Editor, { type BeforeMount, type OnChange, type OnMount } from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useTheme } from "@/components/ui/theme-provider";

export type WorkspaceLanguage = "python3" | "cpp" | "c" | "java" | "javascript" | "go" | "rust";

type EditorLanguage = WorkspaceLanguage | "markdown" | "plaintext";

const MONACO_LANG: Record<EditorLanguage, string> = {
  markdown: "markdown",
  plaintext: "plaintext",
  python3: "python",
  cpp: "cpp",
  c: "c",
  java: "java",
  javascript: "javascript",
  go: "go",
  rust: "rust",
};

function defineInterviewForgeThemes(monaco: typeof Monaco, prefix: string, fileMode: boolean) {
  monaco.editor.defineTheme(prefix + "-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6A9955" },
      { token: "comment.doc", foreground: "6A9955" },
      { token: "comment.line", foreground: "6A9955" },
      { token: "comment.block", foreground: "6A9955" },
    ],
    colors: {
      "editor.background": "#0a0e17",
      "editor.foreground": "#d4d4d8",
      "editorLineNumber.foreground": fileMode ? "#94a3b8" : "#64748b",
      "editorLineNumber.activeForeground": "#cbd5e1",
      "editor.selectionBackground": "#3730a380",
      "editor.inactiveSelectionBackground": "#33415566",
      "editorCursor.foreground": "#a5b4fc",
      "editorIndentGuide.background1": "#1e293b",
      "editorIndentGuide.activeBackground1": "#475569",
    },
  });
  monaco.editor.defineTheme(prefix + "-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: fileMode ? "426435" : "587A45" },
      { token: "comment.doc", foreground: fileMode ? "426435" : "587A45" },
      { token: "comment.line", foreground: fileMode ? "426435" : "587A45" },
      { token: "comment.block", foreground: fileMode ? "426435" : "587A45" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#0f172a",
      "editorLineNumber.foreground": fileMode ? "#475569" : "#94a3b8",
      "editorLineNumber.activeForeground": "#475569",
      "editor.selectionBackground": "#c7d2fe",
      "editor.inactiveSelectionBackground": "#e2e8f0",
      "editorCursor.foreground": "#4f46e5",
      "editorIndentGuide.background1": "#e2e8f0",
      "editorIndentGuide.activeBackground1": "#94a3b8",
    },
  });
}

function subscribeToReducedMotion(onChange: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function getReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Monaco's toggle is global, but getOption(tabFocusMode) only sees the local
// editor setting. Use an action precondition to test the effective context key.
function restoreTabIndentation(editor: Monaco.editor.IStandaloneCodeEditor) {
  const id = "round.restoreTabIndentation";
  const action = editor.addAction({
    id,
    label: "Restore Tab indentation",
    precondition: "editorTabMovesFocus",
    run: (ed) => ed.trigger("round", "editor.action.toggleTabFocusMode", {}),
  });
  void editor.getAction(id)?.run();
  action.dispose();
}

type ChangeProps =
  | { path: string; onChange: (value: string, modelPath: string) => void }
  | { path?: undefined; onChange: (value: string) => void };

export function CodeWorkspaceEditor({
  language,
  value,
  onChange,
  readOnly,
  className,
  preserveCursor = false,
  path,
  tabSize = 4,
  label,
}: {
  language: EditorLanguage;
  value: string;
  readOnly?: boolean;
  className?: string;
  preserveCursor?: boolean;
  tabSize?: number;
  label?: string;
} & ChangeProps) {
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const fileMode = path !== undefined;
  const file = useRef({ path, value });
  // A cached model can be stale even when two consecutive value props are
  // equal. Reconcile on model attachment as well as session updates.
  function syncFile(model?: Monaco.editor.ITextModel | null) {
    const expected = file.current;
    if (model && model.uri.path === "/" + expected.path && model.getValue() !== expected.value) {
      model.setValue(expected.value);
    }
  }

  useLayoutEffect(() => {
    file.current = { path, value };
    if (fileMode) syncFile(editorRef.current?.getModel());
  }, [fileMode, path, value]);

  useLayoutEffect(() => {
    if (!fileMode) return;
    return () => {
      if (editorRef.current) restoreTabIndentation(editorRef.current);
    };
  }, [fileMode]);

  const handleChange: OnChange = (text, event) => {
    if (path === undefined) return onChange(text ?? "");
    // setValue emits a flush, including while the previous render's listener
    // is still installed. Route only real edits, using the live model URI.
    const model = editorRef.current?.getModel();
    if (!event.isFlush && model) onChange(model.getValue(), model.uri.path.slice(1));
  };

  const selectionToRestore = useRef<Monaco.Selection | null>(null);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (preserveCursor && editor && value !== editor.getValue()) selectionToRestore.current = editor.getSelection();
  }, [preserveCursor, value]);
  useEffect(() => {
    const editor = editorRef.current;
    const selection = selectionToRestore.current;
    if (editor && selection) editor.setSelection(selection);
    selectionToRestore.current = null;
  }, [value]);
  const { theme } = useTheme();
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, getReducedMotion, () => false);
  const prefix = path ? "interviewforge-file" : "interviewforge";
  const editorTheme = theme === "dark" ? prefix + "-dark" : prefix + "-light";

  const beforeMount: BeforeMount = (monaco) => {
    defineInterviewForgeThemes(monaco, prefix, !!path);
  };

  const onMount: OnMount = (ed, monaco) => {
    editorRef.current = ed;
    monaco.editor.setTheme(editorTheme);
    if (path) {
      const models = new Set<Monaco.editor.ITextModel>();
      function remember() {
        const model = ed.getModel();
        if (model) {
          models.add(model);
          syncFile(model);
        }
      }
      remember();
      ed.onDidChangeModel(remember);
      ed.onDidDispose(() => models.forEach(model => model.dispose()));
    }
    ed.layout();
  };

  return (
    <div data-proctoring-editor onKeyDownCapture={(event) => {
      // Keep native Tab traversal local to read-only files. Never write the
      // shared Monaco setting to implement read-only navigation.
      if (fileMode && readOnly && event.key === "Tab") event.stopPropagation();
    }} className={className ?? "min-h-0 min-w-0 flex-1"} onCopyCapture={() => {
      const editor = editorRef.current;
      const selection = editor?.getSelection();
      const chars = selection ? editor?.getModel()?.getValueLengthInRange(selection) ?? 0 : 0;
      document.dispatchEvent(new CustomEvent("if-editor-copy", { detail: { chars } }));
    }}>
      <Editor
        path={path && "file:///" + path.split("/").map(encodeURIComponent).join("/")}
        height="100%"
        language={MONACO_LANG[language]}
        theme={editorTheme}
        {...(fileMode ? { defaultValue: value } : { value })}
        beforeMount={beforeMount}
        onMount={onMount}
        onChange={handleChange}
        options={{
          tabSize,
          insertSpaces: true,
          detectIndentation: false,
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 14,
          lineHeight: 22,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          scrollBeyondLastLine: false,
          wordWrap: "on",
          autoIndent: "full",
          formatOnPaste: false,
          formatOnType: false,
          autoClosingBrackets: "always",
          autoClosingQuotes: "always",
          autoSurround: "languageDefined",
          bracketPairColorization: { enabled: true },
          readOnly: readOnly ?? false,
          readOnlyMessage: { value: "This code is read-only." },
          smoothScrolling: !reducedMotion,
          cursorBlinking: reducedMotion ? "solid" : "smooth",
          ariaLabel: label ?? (readOnly ? "Read-only code editor" : "Code editor"),
          padding: { top: 12, bottom: 12 },
        }}
      />
    </div>
  );
}
