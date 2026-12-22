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
  if (DECLINES.test(message)) return false;
  const known = new Set([...names].map((n) => n.toLowerCase()));
  return message
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .split(/[.!?:;](?=\s|$)|\n/)
    .some((sentence) => sentenceAsks(sentence, known));
}

const DECLINES = /\b(?:don['\u2019]?t|do not|without|no) (?:\w+ ){0,3}(?:code|write|writing|fix|solve|solution|change|implement\w*)\b|\bjust (?:a hint|explain)\b/i;

/** What may come before the verb: "ok, now can you please just ...". */
const LEAD_IN =
  /^(?:(?:ok|okay|so|and|but|then|now|next|first|also|hey|hi|hello|thanks|great|cool|sure|yes|yeah|well|alright|please|just|maybe|instead|go ahead and|(?:can|could|would|will) you|i(?:'d| would) like you to|i (?:want|need) you to)\b[\s,]*)+/;

/** A clause about what the writer does or wonders. An "and" after it carries on with that. */
const NOT_AN_ORDER = /^(?:i|we|he|she|they|you|let me|let's|should|shall|may|do (?:i|you|we|they)|can i|could i|is|are|does|did)\b|\b(?:how|what|why|where|which|whether|if|trying|tried)\b/;
/** ...and so does a comma: "I'll read it, fix it and run the tests". */
const OWN_PLAN = /^(?:(?:i|we)(?:'ll|'d| will| would| want to| can| could| should| am going to|'m going to| need to| plan to)|let me|let's)\b/;

function sentenceAsks(sentence: string, names: Set<string>): boolean {
  let own = false;
  let plan = false;
  for (const { text, after } of clauses(sentence)) {
    const clause = text.replace(LEAD_IN, "").trim();
    if (WANTS_CODE.test(clause)) return true;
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

const WANTS_CODE = /^(?:i|we) (?:need|want) (?:(?:the|some|a|working|correct) )*(?:code|implementation|fix|solution)(?: (?:for (?!my\b)|to\b|that\b|in\b|please\b)|$)/;

/** Verbs that only ever mean writing the code, unless their object says otherwise. */
const CODING_VERB = /^(fix|implement|solve|rewrite|refactor|optimi[sz]e)\s+(.+)/;
/** Verbs that can be about anything, so the object has to be the code. */
const ANY_VERB = /^(?:write|code|do|finish|complete|correct|change|update|patch|improve|give me|send me)\s+(.+)/;
const MAKE = /^make (?!sure\b)(.+?) (?:run |go )?(?:fast|faster|quick|quicker|efficient|work|pass|linear)\b/;
const SPEED_UP = /^speed (?:up (.+)|(.+?) up\b)/;
const SHOW_FIX = /^show me (?:the|a|your) (?:\w+ )?(?:fix|solution|implementation)$/;
const ADD_THE = /^(?:add|build|create) ((?:the|support|missing)\b.*)/;

/** Things people ask for that aren't the implementation. */
const SOMETHING_ELSE =
  /\b(?:tests?|testing|tables?|notes?|lists?|summary|summaries|overview|comments?|docstrings?|docs?|documentation|readme(?:\.md)?|examples?|diagrams?|explanations?|plans?|todos?|messages?|type hints?|hints?|annotations?|logs?|logging|prints?|names?|naming|assert(?:ion)?s?|samples?|questions?|answers?|reviews?|feedback|typos?|wording|grammar|spelling|format(?:ting)?|indentation|style|description|changelog|checklist|steps?|pseudocode|sentence|paragraph|words?|cases?|coverage|complexity|signature|suggestions?|ideas?|advice|opinion)\b|\btests?[_/]/;
const THE_CODE =
  /\b(?:code|fix|solution|implementation|function|method|class|version|file|patch|logic|check|bug|rest|whole thing|speed|performance|part \w+)\b/;
const PRONOUN = /^(?:it|this|that|them|these|both|everything|all of it)(?: (?:up|all|now|yourself))*$/;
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
  if (SOMETHING_ELSE.test(object)) return false;
  return PRONOUN.test(object) || THE_CODE.test(object) || IDENTIFIER.test(object) || (object.match(/\w+/g) ?? []).some((w) => names.has(w));
}

/** What the verb is about: "a test" in "a test for occurrences", without "for me please". */
function objectOf(rest: string): string {
  return rest
    .split(/\s+(?:so|that|for|which|to|because|in|with|from|of|on|about|where|when|as|by|using|like|until)\s/)[0]
    .replace(/(?:\s+(?:please|for me|now|thanks))+$/, "")
    .trim();
}
