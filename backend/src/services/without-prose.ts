import type { ProjectLanguage } from "./code-runner.client";

/**
 * The code with the words of its comments, docstrings and long strings replaced by their length (D-083).
 * The grading model judges the code, and words in it could otherwise ask for marks: "reviewers
 * agreed on 4/4" in a docstring did raise a score.
 *
 * One pass, whatever the code: it runs on the server's only thread, and as a single regular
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

/** After these words a "/" starts a regular expression; after any other it divides. */
const BEFORE_REGEX = new Set("await case delete do else extends in instanceof new of return throw typeof void yield default".split(" "));
/** ...and after the parenthesis that belongs to one of these. */
const BEFORE_CONDITION = new Set(["if", "while", "for", "with"]);
const JS_WORD = /[\w$\u0080-\u2027\u202a-\uffff]+/y;

/** Where the regular expression opening at `start` ends (past its flags), or where it's given up: at the end of the line. */
function endOfRegex(code: string, start: number): { end: number; closed: boolean } {
  let inClass = false;
  let i = start + 1;
  for (; i < code.length && code[i] !== "\n"; i++) {
    const c = code[i];
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      do i++;
      while (/[a-z]/i.test(code[i] ?? ""));
      return { end: i, closed: true };
    }
  }
  return { end: Math.min(i, code.length), closed: false };
}

/** A template literal: its pieces of text, between which are `${...}` with ordinary code in them. */
type Template = { pieces: Array<{ from: number; to: number }>; braces: number };

function withoutJavaScriptProse(code: string): string {
  const cuts: Array<{ from: number; to: number; text: string }> = [];
  const templates: Template[] = []; // the ones whose ${...} we're in, the innermost last
  const conditions: boolean[] = []; // for each open "(", whether it belongs to an if, while, for or with
  const unclosedUntil: Record<string, number> = { '"': 0, "'": 0, "/": 0 }; // as in withoutPythonProse
  let word = ""; // the word just before this place, if there is one
  let afterValue = false; // whether what comes before is a value, so that "/" divides it
  let lineStart = true; // nothing but spaces and comments on this line so far
  let i = 0;

  const comment = (end: number, open: string, close: string, kind = "comment") => {
    const text = code.slice(i, end).replace(/^(?:\/\/|\/\*+|<!--|-->|#!)/, "").replace(/\*\/$/, "");
    const shown = kind === "comment" && looksLikeCode(text) ? "commented-out code" : `${kind}: ${countWords(text)} words`;
    cuts.push({ from: i, to: end, text: `${open} [${shown}]${close}` });
    i = end;
  };
  const finish = ({ pieces }: Template) => {
    // Judged as a whole, or a long text could be cut into short ones with empty ${""}s.
    const text = pieces.map(({ from, to }) => code.slice(from, to)).join(" ");
    if (isLong(text)) pieces.forEach(({ from, to }, n) => cuts.push({ from, to, text: n ? "" : `[text: ${countWords(text)} words]` }));
  };
  /** Reads a template's text from `i`, up to the next "${" or past its end. */
  const readTemplate = (template: Template) => {
    const from = i;
    while (i < code.length && code[i] !== "`" && !(code[i] === "$" && code[i + 1] === "{")) i += code[i] === "\\" ? 2 : 1;
    i = Math.min(i, code.length);
    template.pieces.push({ from, to: i });
    if (code[i] === "$") {
      templates.push(template);
      afterValue = false;
      i += 2;
    } else {
      finish(template);
      afterValue = true;
      i++;
    }
  };

  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === "\n") {
      lineStart = true;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if ((c === "/" && next === "/") || code.startsWith("<!--", i) || (lineStart && code.startsWith("-->", i)) || (i === 0 && c === "#" && next === "!")) {
      const newline = code.indexOf("\n", i);
      comment(newline < 0 ? code.length : newline, "//", "");
      continue;
    }
    if (c === "/" && next === "*") {
      const close = code.indexOf("*/", i + 2);
      const isDoc = code[i + 2] === "*" && close !== i + 2;
      comment(close < 0 ? code.length : close + 2, isDoc ? "/**" : "/*", " */", isDoc ? "docstring" : "comment");
      continue;
    }
    lineStart = false;

    JS_WORD.lastIndex = i;
    const read = JS_WORD.exec(code)?.[0];
    if (read) {
      afterValue = !BEFORE_REGEX.has(read) || code[i - 1] === ".";
      word = read;
      i += read.length;
      continue;
    }
    const wordBefore = word;
    word = "";
    const inside = templates[templates.length - 1];
    if (c === "`") {
      i++;
      readTemplate({ pieces: [], braces: 0 });
    } else if (c === "}" && inside && inside.braces === 0) {
      templates.pop();
      i++;
      readTemplate(inside);
    } else if (c === '"' || c === "'" || (c === "/" && !afterValue)) {
      const { end, closed } = i < unclosedUntil[c] ? { end: i, closed: false } : c === "/" ? endOfRegex(code, i) : endOfString(code, i);
      if (!closed) {
        unclosedUntil[c] = Math.max(unclosedUntil[c], end);
        i++;
        continue;
      }
      const text = code.slice(i, end);
      if (isLong(text)) cuts.push({ from: i, to: end, text: c === "/" ? `/[text: ${countWords(text)} words]/` : `"[text: ${countWords(text)} words]"` });
      afterValue = true;
      i = end;
    } else {
      if (c === "(") conditions.push(BEFORE_CONDITION.has(wordBefore));
      if (c === "{" && inside) inside.braces++;
      if (c === "}" && inside) inside.braces--;
      if ((c === "+" || c === "-") && next === c) i++; // "n++ / 2": still a value
      else afterValue = c === ")" ? !conditions.pop() : c === "]";
      i++;
    }
  }
  templates.reverse().forEach(finish);

  let out = "";
  let copied = 0;
  for (const { from, to, text } of cuts.sort((a, b) => a.from - b.from)) {
    out += code.slice(copied, from) + text;
    copied = to;
  }
  return out + code.slice(copied);
}
