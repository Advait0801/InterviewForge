/**
 * Whether a chat message asks for the implementation itself (D-082): "fix it", "write
 * book_series", "can you make it faster?". A planted flaw may only answer such a request, so
 * when in doubt the answer is no: a missed request costs nothing, a wrong yes hands a flaw to
 * someone who asked for a test or a review.
 *
 * Looking for words like "add" or "change" anywhere isn't enough ("check my change", "add a
 * unit test"). So the message is split into clauses, and one of them has to be an order or a
 * "can you", with a verb for writing code, whose object is the code.
 */
export function asksForCode(message: string, names: Iterable<string> = []): boolean {
  const text = tidy(message, names);
  if (DECLINES.test(text)) return false;
  const known = new Set([...names].map((n) => n.toLowerCase()));
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .split(/[.!?:;](?=\s|$)|\n/)
    .some((sentence) => sentenceAsks(sentence, known));
}

/** How people type in a chat, and what it stands for. */
const SHORTHAND: Array<[RegExp, string]> = [
  [/\b(?:pls|plz|plse|pleas|kindly)\b/gi, "please"],
  [/\b(?:u|ya)\b/gi, "you"],
  [/\bur\b/gi, "your"],
  [/\b(?:thx|thnx|tnx|ty)\b/gi, "thanks"],
  [/\b(?:yo|heya)\b/gi, "hey"],
  [/\bgimme\b/gi, "give me"],
  [/\blemme\b/gi, "let me"],
  [/\bwanna\b/gi, "want to"],
  [/\bgonna\b/gi, "going to"],
  [/\b(do|ca|wo|does|did|is|should|would|could)nt\b/gi, "$1n't"],
  [/\bim\b/gi, "i'm"],
  [/\bteh\b/gi, "the"],
  [/ n (?=\w)/gi, " and "],
  [/ (?:asap|real quick|rq)\b/gi, " now"],
];
/** Long enough that one slip still leaves the word plain. Short ones ("fix", "solve") are too close to others. */
const SPELLED = ["implement", "optimize", "optimise", "rewrite", "refactor", "function", "solution"];

/**
 * The message with chat shorthand written out, and a one-letter slip in a coding word or in one of
 * the project's own `names` put right.
 */
export function tidy(message: string, names: Iterable<string> = []): string {
  const words = [...SPELLED, ...[...names].filter((n) => n.length >= 7)];
  const written = SHORTHAND.reduce((text, [short, long]) => text.replace(short, long), message);
  return written.replace(/\w{6,}(?:\.\w+)?/g, (word) => {
    const lower = word.toLowerCase();
    if (words.some((w) => lower.startsWith(w.toLowerCase()))) return word; // right, or an ending: "implemented"
    return words.find((w) => oneSlip(lower, w.toLowerCase())) ?? word;
  });
}

/** One letter missing, extra, wrong, or two swapped. A missing plural "s" is another word, not a slip. */
function oneSlip(a: string, b: string): boolean {
  if (`${a}s` === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (x: string, from: number) => x.slice(from);
  return (
    rest(a, i + 1) === rest(b, i + 1) ||
    rest(a, i) === rest(b, i + 1) ||
    rest(a, i + 1) === rest(b, i) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(a, i + 2) === rest(b, i + 2))
  );
}

const DECLINES = /\b(?:don['\u2019]?t|do not|without|no) (?:\w+ ){0,3}(?:code|write|writing|fix|solve|solution|change|implement\w*)\b|\bjust (?:a hint|explain)\b/i;

/** What may come before the verb: "ok, now can you please just ...". */
const LEAD_IN =
  /^(?:(?:ok|okay|so|and|but|then|now|next|first|also|hey|hi|hello|thanks|great|cool|sure|yes|yeah|well|alright|please|just|maybe|instead|go ahead and|(?:can|could|would|will) you|i(?:'d| would) like you to|i (?:want|need) you to|(?:(?:do )?you )?want to(?=.* for me\b))\b[\s,]*)+/;

/** A clause about what the writer does or wonders. An "and" after it carries on with that. */
const NOT_AN_ORDER = /^(?:i|we|he|she|they|you|let me|let's|should|shall|may|do (?:i|you|we|they)|can i|could i|is|are|does|did)\b|\b(?:how|what|why|where|which|whether|if|trying|tried)\b/;
/** ...and so does a comma: "I'll read it, fix it and run the tests". */
const OWN_PLAN = /^(?:(?:i|we)(?:'ll|'d| will| would| want to| can| could| should| am going to|'m going to| need to| plan to)|let me|let's)\b/;

function sentenceAsks(sentence: string, names: Set<string>): boolean {
  let own = false;
  let plan = false;
  for (const { text, after } of clauses(sentence)) {
    const clause = text.replace(LEAD_IN, "").trim();
    if (wantsCode(clause, names) || YOU_DO_IT.test(clause)) return true;
    const polite = /\b(?:please|you)\b/.test(text.slice(0, text.length - clause.length));
    const carriesOn = !polite && (after === "," ? plan : own);
    if (carriesOn) continue;
    own = NOT_AN_ORDER.test(clause);
    plan = OWN_PLAN.test(clause);
    if (!own && isOrder(clause, names)) return true;
  }
  return false;
}

function clauses(sentence: string): Array<{ text: string; after: "," | "and" | "" }> {
  const parts = sentence.split(/(,\s+(?:and |but |then |so )?|\s+(?:and|but|then)\s+)/);
  return parts.flatMap((text, i) =>
    i % 2 || !text.trim() ? [] : [{ text: text.trim(), after: i === 0 ? ("" as const) : parts[i - 1].startsWith(",") ? ("," as const) : ("and" as const) }]
  );
}

const YOU_DO_IT = /^you (?:do|fix|write|code|finish) (?:it|this|that)\b(?! (?:up )?(?:differently|like|when|if))/;
const WANTS_CODE = /^(?:(?:i|we) )?(?:need|want) (?:(?:the|some|a|working|correct) )*(?:code|implementation|fix|solution)(?: (?:for (?!my\b)|to\b|that\b|in\b|please\b)|$)/;

/** "I need a faster peak_usage", "we need the check fixed": the wish names the code and what it should become. */
const WANTS_BETTER = /^(?:(?:i|we) )?(?:need|want) (?:an? |the )?(?:much )?(?:faster|quicker|working|correct|fixed|better|proper|optimi[sz]ed|efficient) (.+)/;
const WANTS_DONE = /^(?:(?:i|we) )?(?:need|want) (.+?) (?:implemented|fixed|written|rewritten|solved|optimi[sz]ed|finished|done|coded|faster|working)$/;

function wantsCode(clause: string, names: Set<string>): boolean {
  if (WANTS_CODE.test(clause)) return true;
  const wish = WANTS_BETTER.exec(clause)?.[1] ?? WANTS_DONE.exec(clause.replace(/(?: (?:please|now|for me|thanks))+$/, ""))?.[1];
  return wish !== undefined && isTheCode(objectOf(wish), names);
}

/** Verbs that only ever mean writing the code, unless their object says otherwise. */
const CODING_VERB = /^(fix|implement|solve|rewrite|refactor|optimi[sz]e)\s+(.+)/;
/** Verbs that can be about anything, so the object has to be the code. */
const ANY_VERB = /^(?:write|code|do|finish|complete|correct|change|update|patch|improve|sort out|give me|give|send me)\s+(.+)/;
const MAKE = /^make (?!sure\b)(.+?) (?:run |go )?(?:fast|faster|quick|quicker|efficient|work|pass|linear)\b/;
const SPEED_UP = /^speed (?:up (.+)|(.+?) up\b)/;
const SHOW_FIX = /^show me (?:the|a|your) (?:\w+ )?(?:fix|solution|implementation)$/;
const ADD_THE = /^(?:add|build|create) ((?:the|support|missing)\b.*)/;

/** Things people ask for that aren't the implementation. */
const SOMETHING_ELSE =
  /\b(?:tests?|testing|tables?|notes?|lists?|summary|summaries|overview|comments?|docstrings?|docs?|documentation|readme(?:\.md)?|examples?|diagrams?|explanations?|plans?|todos?|messages?|type hints?|hints?|annotations?|logs?|logging|prints?|names?|naming|assert(?:ion)?s?|samples?|questions?|answers?|reviews?|feedback|typos?|wording|grammar|spelling|format(?:ting)?|indentation|style|description|changelog|checklist|steps?|pseudocode|sentence|paragraph|words?|cases?|coverage|complexity|signature|suggestions?|ideas?|advice|opinion|understanding|confusion|assumptions?|thinking|walkthrough|walk-through)\b|\btests?[_/]/;
const THE_CODE =
  /\b(?:code|fix|solution|implementation|function|method|class|version|file|patch|logic|check|bug|rest|whole thing|speed|performance|report|part \w+|(?:next|first|second|third|last|whole|this) part)\b/;
/** "Do a quick check", "do another pass": something to be done, not something to be written. */
const AN_ACTIVITY = /^(?:an?|another|one|some)\b.*\b(?:check|run|pass|look)$/;
const PRONOUN = /^(?:it|this|that|them|these|both|everything|all of it|this one|that one)(?: (?:up|all|now|yourself))*$/;
const IDENTIFIER = /[\w/]+\.(?:py|js)\b|\w+\(|`[^`]+`|\w_\w/;

function isOrder(clause: string, names: Set<string>): boolean {
  if (/\bmyself\b/.test(clause)) return false;
  const coding = CODING_VERB.exec(clause);
  if (coding) {
    const object = objectOf(coding[2]);
    // "Fix the failing test" is about the code: the tests themselves can't be edited.
    if (coding[1] === "fix" && /^(?:(?:the|this|that|these|those) )?(?:(?:failing|red|broken) tests?|test_\w+)$/.test(object)) return true;
    // "Fix looks good", "fix for conflicts": a noun, not an order.
    return object !== "" && !/^(?:looks?|works?|is|was|seems?|for|applied|done|did|didn't|has|doesn't|still)\b/.test(object) && !SOMETHING_ELSE.test(object);
  }
  const made = MAKE.exec(clause);
  if (made) return /\btests?$/.test(made[1]) || !SOMETHING_ELSE.test(made[1]);
  const sped = SPEED_UP.exec(clause);
  if (sped) return !SOMETHING_ELSE.test(sped[1] ?? sped[2]);
  if (SHOW_FIX.test(objectOf(clause))) return true;
  const added = ADD_THE.exec(clause);
  if (added) return IDENTIFIER.test(clause) && !SOMETHING_ELSE.test(clause);
  const any = ANY_VERB.exec(clause);
  if (!any) return false;
  const object = objectOf(any[1]);
  return PRONOUN.test(object) || isTheCode(object, names);
}

function isTheCode(object: string, names: Set<string>): boolean {
  if (SOMETHING_ELSE.test(object) || AN_ACTIVITY.test(object)) return false;
  return THE_CODE.test(object) || IDENTIFIER.test(object) || (object.match(/\w+/g) ?? []).some((w) => names.has(w));
}

/** What the verb is about: "a test" in "a test for occurrences", without "for me please". */
function objectOf(rest: string): string {
  return rest
    .split(/\s+(?:so|that|for|which|to|because|in|with|from|of|on|about|where|when|as|by|using|like|until|over)\s/)[0]
    .replace(/(?:\s+(?:please|for me|now|thanks))+$/, "")
    .trim();
}
