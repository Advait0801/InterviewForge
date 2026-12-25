import Markdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";
import { useState } from "react";
import { Button } from "@/components/ui/button";

function Block({ text, label }: { text: string; label: string }) {
  const [status, set] = useState("Copy");
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1">
        <span className="font-mono text-xs">{label}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              set("Copied");
            } catch {
              set("Copy failed");
            }
          }}
        >
          {status}
        </Button>
      </div>
      <pre tabIndex={0} className="overflow-auto p-3 text-xs leading-5">
        <code>{text}</code>
      </pre>
    </div>
  );
}

const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline"
    >
      {children}
    </a>
  ),
  img: () => null,
  h1: ({ children }) => <strong>{children}</strong>,
  h2: ({ children }) => <strong>{children}</strong>,
  h3: ({ children }) => <strong>{children}</strong>,
  h4: ({ children }) => <strong>{children}</strong>,
  h5: ({ children }) => <strong>{children}</strong>,
  h6: ({ children }) => <strong>{children}</strong>,
  pre: ({ node }) => {
    const code = node?.children[0];
    if (code?.type !== "element") return null;
    const value = code.children[0];
    const meta = String(code.data?.meta ?? "");
    const lang = String(code.properties.className ?? "").replace(
      /^language-/,
      "",
    );
    const label = (meta || lang)
      .replace(/^(?:file(name)?|title)=/, "")
      .replace(/^["']|["']$/g, "");
    return (
      <Block
        label={label}
        text={value?.type === "text" ? value.value.replace(/\n$/, "") : ""}
      />
    );
  },
};
export function Reply({ text }: { text: string }) {
  return (
    <div className="min-w-0 space-y-2 overflow-x-auto wrap-anywhere text-sm leading-6 [&_ol]:list-decimal [&_ul]:list-disc [&_li]:ml-5 [&_blockquote]:border-l-2 [&_blockquote]:pl-2">
      <Markdown skipHtml remarkPlugins={[gfm]} components={components}>
        {text}
      </Markdown>
    </div>
  );
}
