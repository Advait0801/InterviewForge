import { Parser, tokTypes } from "acorn";
import type { ProjectLanguage } from "./code-runner.client";

/**
 * The code with the words of its comments, docstrings and long strings replaced by their length (D-083).
 * The grading model judges the code, and words in it could otherwise ask for marks: "reviewers
 * agreed on 4/4" in a docstring did raise a score.
 *
 * Linear, whatever the code: it runs on the server's only thread, and as a single regular
 * expression it took seconds on a file of unclosed quotes.
 */
export function withoutProse(code: string, language: ProjectLanguage): string {
  return language === "javascript" ? withoutJavaScriptProse(code) : withoutPythonProse(code);
}

/** A string this long is a message to somebody, not a key or a format. */
const LONG_STRING_WORDS = 5;
/** ...and so is one with this many characters, however few spaces it has. */
const LONG_STRING_CHARS = 40;

/** Scripts that don't put spaces between words. */
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\p{Script=Tibetan}";
/** A word in any script. Without spaces to go by, each character counts as one, and so does a symbol that isn't ASCII. */
const WORD = new RegExp(`[${UNSPACED}]|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}_])+|(?![\\x00-\\x7F])\\p{S}`, "gu");
const countWords = (text: string) => text.match(WORD)?.length ?? 0;
const isLong = (text: string) => text.length > LONG_STRING_CHARS || countWords(text) >= LONG_STRING_WORDS;

/** A comment that is really a line of code: an assignment, a call, or a bare statement. */
function looksLikeCode(comment: string): boolean {
  if (/\w\s*=\s*\S/.test(comment) || /^\s*(?:return|import|from|raise)\s+\w+\s*$/.test(comment)) return true;
  // "name(" with a ")" later on its line. Looked for apart: one pattern for both is quadratic on "a(a(a(".
  return comment.split(/[\r\u2028\u2029]/).some((line) => {
    const call = line.search(/\w\(/);
    return call >= 0 && line.lastIndexOf(")") >= call + 2;
  });
}

/** Where the plain string opening at `start` ends (past its quote), or where it's given up: an unescaped line end, or the end of the code. */
function endOfString(code: string, start: number): { end: number; closed: boolean } {
  let i = start + 1;
  while (i < code.length && code[i] !== "\n") {
    if (code[i] === code[start]) return { end: i + 1, closed: true };
    i += code[i] === "\\" ? 2 : 1;
  }
  return { end: i, closed: false };
}

/** Where the triple-quoted string opening at `start` ends. As in Python, raw strings included, a quote after a backslash doesn't close it. */
function endOfTriple(code: string, start: number): number {
  const quotes = code.slice(start, start + 3);
  let i = start + 3;
  while (i < code.length) {
    if (code[i] === "\\") i += 2;
    else if (code.startsWith(quotes, i)) return i + 3;
    else i++;
  }
  return code.length;
}

function withoutPythonProse(code: string): string {
  // A quote that never closes makes every later one of its kind, up to where the search gave up,
  // an escaped one that can't close either. Remembering that place keeps this to one pass.
  const unclosedUntil: Record<string, number> = { '"': 0, "'": 0 };
  let out = "";
  let copied = 0; // everything before this has been written to `out`
  const replace = (from: number, to: number, text: string) => {
    out += code.slice(copied, from) + text;
    copied = to;
  };

  for (let i = 0; i < code.length; ) {
    const c = code[i];
    if (c === "#") {
      const newline = code.indexOf("\n", i);
      const end = newline < 0 ? code.length : newline;
      const text = code.slice(i + 1, end);
      replace(i, end, looksLikeCode(text) ? "# [commented-out code]" : `# [comment: ${countWords(text)} words]`);
      i = end;
    } else if (c !== '"' && c !== "'") {
      i++;
    } else if (code.startsWith(c.repeat(3), i)) {
      const end = endOfTriple(code, i);
      replace(i, end, `"""[docstring: ${countWords(code.slice(i, end))} words]"""`);
      i = end;
    } else if (i < unclosedUntil[c]) {
      i++;
    } else {
      const { end, closed } = endOfString(code, i);
      if (!closed) {
        unclosedUntil[c] = end;
        i++;
        continue;
      }
      const text = code.slice(i, end);
      if (isLong(text)) replace(i, end, `"[text: ${countWords(text)} words]"`);
      i = end;
    }
  }
  return out + code.slice(copied);
}

/**
 * acorn, without its bookkeeping of which names are declared where: that takes quadratic time on a file of
 * nothing but declarations, and a name declared twice is no reason not to read a file.
 */
const Reader = Parser.extend(
  (Base) =>
    class extends (Base as unknown as new (...args: unknown[]) => object) {
      declareName() {}
      checkLocalExport() {}
    } as unknown as typeof Parser
);

type Cut = { from: number; to: number; text: string };

/** What to replace in a file that parses as `sourceType`. Throws when it doesn't. */
function proseIn(code: string, sourceType: "commonjs" | "module"): Cut[] {
  const cuts: Cut[] = [];
  /** The templates being read, the innermost last, each with its pieces of text so far. */
  const templates: Array<Array<{ from: number; to: number }>> = [];
  let last = "";

  Reader.parse(code, {
    ecmaVersion: "latest",
    sourceType,
    allowHashBang: true,
    onComment: (block, text, from, to) => {
      const isDoc = block && text.startsWith("*");
      const words = countWords(text);
      const shown = isDoc ? `docstring: ${words} words` : looksLikeCode(text) ? "commented-out code" : `comment: ${words} words`;
      cuts.push({ from, to, text: isDoc ? `/** [${shown}] */` : block ? `/* [${shown}] */` : `// [${shown}]` });
    },
    onToken: ({ type, start: from, end: to }) => {
      const text = code.slice(from, to);
      if (type === tokTypes.string && isLong(text)) cuts.push({ from, to, text: `"[text: ${countWords(text)} words]"` });
      if (type === tokTypes.regexp && isLong(text)) cuts.push({ from, to, text: `/[text: ${countWords(text)} words]/` });
      if (type.label === "template" || type.label === "invalidTemplate") templates[templates.length - 1].push({ from, to });
      if (type === tokTypes.backQuote) {
        // There is a piece of text, maybe an empty one, before every closing backquote and never before an opening one.
        if (last !== "template" && last !== "invalidTemplate") templates.push([]);
        else {
          // Judged as a whole, or a long text could be cut into short ones with empty ${""}s.
          const pieces = templates.pop()!;
          const whole = pieces.map((p) => code.slice(p.from, p.to)).join(" ");
          if (isLong(whole)) pieces.forEach((p, n) => cuts.push({ ...p, text: n ? "" : `[text: ${countWords(whole)} words]` }));
        }
      }
      last = type.label;
    },
  });
  return cuts;
}

/**
 * Read by a real parser, because only one can tell a division from a regular expression, and taking one for the
 * other hides where the next comment or string begins (D-085). Node reads a .js file as CommonJS and then as a
 * module, so this does too. A file that is neither can't run either, and nothing of it is shown: any
 * guess at what in it is code would be a way to get words through.
 */
function withoutJavaScriptProse(code: string): string {
  let cuts: Cut[] | undefined;
  for (const sourceType of ["commonjs", "module"] as const) {
    try {
      cuts = proseIn(code, sourceType);
      break;
    } catch {
      // Not valid, or nested so deeply that the parser ran out of stack.
    }
  }
  if (!cuts) return `// [not shown: ${code.split("\n").length} lines that aren't valid JavaScript]`;
  let out = "";
  let copied = 0;
  for (const { from, to, text } of cuts.sort((a, b) => a.from - b.from)) {
    out += code.slice(copied, from) + text;
    copied = to;
  }
  return out + code.slice(copied);
}
