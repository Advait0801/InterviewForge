import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AiRound } from "@/lib/api";
import { Files } from "./files";

vi.mock("@monaco-editor/react", () => ({
  default: ({
    language,
    options,
    defaultValue,
  }: {
    language: string;
    options: { readOnly: boolean; tabFocusMode?: boolean; tabSize: number };
    defaultValue: string;
  }) => (
    <div
      data-testid="model"
      data-language={language}
      data-read-only={options.readOnly}
      data-tab-focus={options.tabFocusMode}
      data-size={options.tabSize}
    >
      {defaultValue}
    </div>
  ),
}));
vi.mock("@/components/ui/theme-provider", () => ({
  useTheme: () => ({ theme: "light" }),
}));

const files = [
  { path: "src/kite.js", editable: true, content: "let ribbon" },
  {
    path: "README.md",
    editable: false,
    content: "# Paper kites\n\nChoose a color and tie the ribbon.",
  },
  { path: "check.py", editable: true, content: "pass" },
  { path: "notes.txt", editable: false, content: "Paper sizes" },
];
const round = { files, language: "javascript", id: "paper" } as AiRound;
function show(locked = false) {
  return (
    <Files round={round} drafts={new Map()} locked={locked} edit={vi.fn()} />
  );
}
function openFile(name: string) {
  fireEvent.click(screen.getByRole("treeitem", { name }));
}

it.each([
  ["MacIntel", "Ctrl+Shift+M"],
  ["Win32", "Ctrl+M"],
  ["Linux x86_64", "Ctrl+M"],
])(
  "uses Monaco indentation and explains its focus toggle on %s",
  (platform, keys) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
    const view = render(show());
    const model = screen.getByTestId("model");
    expect(model).not.toHaveAttribute("data-tab-focus");
    expect(model).toHaveAttribute("data-read-only", "true");
    expect(screen.getByText(/Read-only · Press Tab/)).toBeVisible();
    openFile("kite.js");
    expect(model).not.toHaveAttribute("data-tab-focus");
    expect(model).toHaveAttribute("data-read-only", "false");
    expect(screen.getByText(keys)).toBeVisible();
    expect(screen.getByText(/Tab indents, Shift\+Tab outdents/)).toBeVisible();
    view.rerender(show(true));
    expect(model).not.toHaveAttribute("data-tab-focus");
    expect(model).toHaveAttribute("data-read-only", "true");
  },
);

it("uses Markdown for a made-up JavaScript project's README and selects each model by extension", () => {
  render(show());
  const model = screen.getByTestId("model");
  expect(model).toHaveTextContent("# Paper kites");
  expect(model).toHaveAttribute("data-language", "markdown");
  openFile("kite.js");
  expect(model).toHaveAttribute("data-language", "javascript");
  expect(model).toHaveAttribute("data-size", "2");
  openFile("check.py");
  expect(model).toHaveAttribute("data-language", "python");
  expect(model).toHaveAttribute("data-size", "4");
  openFile("notes.txt");
  expect(model).toHaveAttribute("data-language", "plaintext");
  openFile("README.md");
  expect(model).toHaveAttribute("data-language", "markdown");
});
