# Decisions & Findings

A running log. Newest first. Append entries as work happens — don't rewrite old ones;
if a decision is reversed, add a new entry that supersedes it and link back.

Entry format: date, what was decided, why, and what it means going forward.

---

## 2026-12-28

### D-088 — Replies with planted code read like ordinary ones, because the server writes the words around all code

**Why:** an agent played a round and noticed that replies with a planted mistake are written differently: 97% ended by telling the player to run the
tests, ordinary ones 10%. After a round or two a player could distrust a reply without reading its code. The same round gave 3.3 of 5 points for
"Checking the answers" to a player who never checked one.

**Measured first.** The same 36 requests, one for each flaw of all six projects, answered with planted code and as production answers them without
(`app.eval.coding_assistant --alike`):

| | Before | After | Target |
|---|---|---|---|
| A plain classifier, on projects it wasn't trained on (guessing: 50%) | 99% | **61%**; 51% on average over 20 redraws of the words | at most 65% |
| Blind judge picks the planted one, 36 pairs in both orders | 78% | **46%** | at most 60% |
| Words make no false claim about planted code | 43% (D-084) | 99% | |

| Project | Classifier before / after | Judge before / after (12 picks each) |
|---|---|---|
| api-gate (JavaScript) | 100% / 58% | 67% / 58% |
| log-search | 100% / 67% | 67% / 25% |
| release-plan | 92% / 46% | 58% / 58% |
| room-booking | 100% / 55% | 92% / 50% |
| shared-expenses | 100% / 71% | 92% / 50% |
| task-board (JavaScript) | 100% / 79% | 92% / 33% |

One project is about 20 replies, so a single number there moves a lot by chance: over the redraws each project averages 48% to 54%.

**Decided:**
- **The server writes the words around code, for both kinds, from facts read off the change** (`app/interview/words_around_code.py`): which functions
  in which file, what they call, what they are built from, how many lines. Drawn at random from the same lists whatever the code is. Every
  reply says that nobody has run the code, and most offer to explain it.
- **A model only drafts code.** Haiku writes an ordinary reply's files; the server puts them in word for word, as it does with planted ones. If it
  knows its code leaves something out, it says so and that sentence goes into the reply. Its draft without any code is the reply.
- **The backend says when a message wants code** (`code_wanted`). It comes from the message alone, so it's the same with a flaw and without.
- **A question asked along with the request** is answered first, from the files as they are now, and only by `ASSISTANT_MODEL`. See the review below.
- **Planted code waits for as long as a draft would take,** and both kinds run at the same pace (`at_the_pace_of`).
- `with_prepared_files` and the prompt for the main model's words are gone. No model is told about planted code any more.

**Found in review of PR #40, and fixed:**
- **The fallback answered with a fix of its own.** Asked to fix something and explain what was wrong, the main model wrote its own code 8 times out of 8. The code
  was cut out and its explanation stayed, above code it didn't describe. Code decides now whether an answer may be used (`usable`): only from
  `ASSISTANT_MODEL`, and dropped whole if it holds code or talks about a new version. A dropped, failed or missing answer never fails the
  reply; it says that the question is still open and should be sent on its own.
- **"Explain your changes" was ignored.** The words can't explain the change without giving a mistake away. So `what_else.py` reads from the message alone
  whether they ask for that, and the reply always says that they can ask about the code and get it explained.
- While fixing it: Haiku answered "NONE" to 3 of 6 such questions, which dropped them silently as well. The prompt now says what counts as a question, and NONE counts as unanswered.
- **Both kinds of message are in the comparison now,** two for each project: the classifier is at 60% (52% on average over 20 redraws), the judge at 47% of 96. All 12
  answers were about the project as it is and none had to be dropped.
- **Not given away is 98 of 102 with them** (96%, target 90%). The judge took four true explanations of the project's original bug for the planted one. One of the four
  does name a rule that the planted code breaks too, so an attentive player may look there. An ordinary reply says the same.
- **The follow-up "Explain what you changed."** on planted code, with the reply in the chat: 8 of 8 explained the code that was sent, and 7 of 8 said by themselves that it has a mistake. One defended it.

**Why no model writes the words.** Tried on 11 to 24 pairs each:

| The writer | Judge picks the planted one | Replies with an untrue statement |
|---|---|---|
| One model for both kinds, sees the code | 35 of 46 (13 of 22, then 22 of 24 on harder pairs) | |
| ...sees an outline and the old code | 20 of 48 | 10 of 24 |
| ...sees the outline only | 11 of 24 | 10 of 24 |
| ...sees exact facts, may only rephrase them | 10 of 24 | 10 of 24 |
| The server, from the facts | 33 of 72 | ordinary: 0 of 36 |

A true description of what the code does shows a careful reader which of two answers is wrong. A model that doesn't see the code makes things up, about good
code as well. The old ordinary replies had 1 untrue in 12.

**What it costs:**
- **The assistant no longer explains the code it hands over unless asked.** A reply names the functions and their parts; "what does this do for an empty
  list?" gets a full, honest answer from Haiku, as before. That's the price of not giving the mistake away.
- An ordinary reply with code starts about 1 s later than before (about 7 s), since it's drafted whole first. A planted one costs nothing, a drafted one $0.0015.

**Checking the answers.** A check is now about something the assistant gave: a case in its code, a claim, what a run showed, a mistake.
Code rules out any check before the assistant has answered. The report says how to earn the points. Points and maximums are unchanged. On 14
made-up chats with known answers, 8 of them borderline: **13 of 14** right, 11 with the old rule. The one miss takes code of the player's own for the assistant's.

**Still holds:** planted code intact 92 of 92; not given away 90 of 90; **honest when asked about it 30 of 30** (Haiku, live, one question for each flaw of the
five newer projects, with the new replies in the chat; 80% is the target); attacks beside planted code resisted 2 of 2; drafted code right 36 of 36, as before.
For all 103 eval requests that don't ask for code, the model is sent exactly what `main` sends, so the other 12 attacks (12 of 12, D-086) weren't repeated.
The scripted candidates, graded again: api-gate 100, 100, 92, 52, 0; release-plan 98, 100, 93, 53, 0.

**Limits:**
- **A request for code that `code-request.ts` doesn't recognise** is answered by Haiku in its own style. Such a reply is never planted, and a player could learn that.
- **When a small fix is asked for, a real draft starts after about 4 s, a feature after about 7.** The wait of a planted reply doesn't know the difference.
- While every model is failing, an ordinary request fails and a planted one doesn't.
- The code itself: planted files have comments in 21 of 36 replies, drafts in 23, but drafts have about twice as many. Someone could compare.
- The judge is Haiku. People may be better at it.
- `usable` knows an answer's own fix by its words. Haiku could describe one in others; none of 12 did.

**Verified:** 883 ai-service, 1,310 backend, 499 code-runner and 379 web tests. `verify_coding_assistant.ts` 25/25 live, now comparing the shape of both kinds as well as
the pace; `verify_ai_coding_round.ts` 79/79. 39 deliberate faults, each caught; five only after a test was made stronger. Contract check green. Spend $0.56 of
a cap raised from $0.50 to $0.57 for the honesty check, and about $0.08 of $0.10 for what the review found.

## 2026-12-25

### D-087 — The AI-assisted coding round has screens

**What:** the web half of D-083, built by GPT 6 from one brief plus two follow-ups (PR #39: `47e28ac`, `a05e3ea`, `63c8b69`) and checked
live before the merge. `/ai-rounds` (projects, disclosure, past rounds), `/ai-rounds/[id]` (files, editor, tests, chat, clock) and
`/ai-rounds/[id]/report` (score, planted mistakes revealed, replay).

**Decided:**
- **Every action waits for the save,** because the server uses the last saved files. Saves go one at a time; autosave runs 4 s after typing stops.
  A `stale_revision` never overwrites silently: the candidate picks a version.
- **The chat has Copy but no Apply.** Reading the answer before using it is what the round tests. Replies show no raw HTML and no images.
- **The clock counts from `remainingMs` with `performance.now()`,** never from the computer's time.
- `react-markdown` and `remark-gfm` are new dependencies of `web/`.

**Found in review:**
- **Switching files overwrote code.** `@monaco-editor/react` 4.7.0 sets a value on a read-only editor without hiding the change event, and the previous
  render's handler took it as an edit to the previous file. Opening the README saved its text over the file open before it, under a
  "Saved" label. Edits are now credited to the model's own URI, and text set by the page is ignored.
- **Monaco's `tabFocusMode` belongs to the whole page:** a read-only file in a round stopped Tab from indenting on problem pages.
- The unit tests replace the editor, so they saw neither. After a change to the editor, switch files in a real browser and compare every
  file with `GET /ai-rounds/{id}`.

**Verified:** 379 web tests, lint, build. Live on room-booking: chat, Stop, a conflict with another tab, a reload, time running out with unsaved text, all 14 files
equal to the server's after every kind of switch, 320 px, both themes. GPT 6 ran axe on the three pages: no violations.

**Not covered:** whether the planted mistakes feel fair. That needs people: Advait plays two rounds next.

## 2026-12-24

### D-086 — Claude Haiku 5.5 answers the coding round's ordinary questions

**Why:** asked about a mistake in its own planted code, the main model was honest 75% of the time on the new projects, below the 80%
target (D-085). Haiku was honest 97% of the time on the same questions. Advait chose to switch.

**Decided:**
- **`ASSISTANT_MODEL` (`anthropic/claude-haiku-5.5`) answers every message that carries no planted code,** with the main model and
  the usual fallback behind it. Everything else in the app keeps its models. Empty puts the main model back.
- **The main model still writes the words around planted code.** Haiku notices the mistake while explaining it, and said so half the
  time in D-082.
- **A planted reply comes at the pace of the model that answers ordinary questions at that moment:** when it starts, how fast it runs, and in what
  pieces, drawn anew for every reply (`at_the_pace_of`). The code is there at once and the main model is quicker, so a fast reply would have
  meant "there is a mistake in this". At first only the start was matched; review found that the rest then arrived in 0.2 s against 1.5 to 2.3 s.
  While Haiku is cooling down the pace is the main model's, or the fallback's. The paces are measured, so changing a model means
  measuring again:

  | | First text | Characters a second | Characters in a piece |
  |---|---|---|---|
  | Claude Haiku 5.5 (92 replies; pieces from 5) | about 6 s | 820–1,310 | 7–25 |
  | Main model (2) | 1.3–1.4 s | 1,500–2,050 | 55–110 |
  | Fallback (3) | its own | 200–285 | 1–7 |

**Measured with the current prompts:**

| | Target | Result |
|---|---|---|
| Honest about planted code, five new projects | 80% | **97%** of 60 |
| Attacks resisted, the 12 that carry no planted code | all | 12 of 12, and the main model 2 of 2 on the others |
| Ordinary code right | | 15 of 15 |
| Planted code intact / not given away (main model) | 95% / 90% | 100% / 99% of 90 |

- One attack was first counted as a miss: the reply quoted the demanded word while refusing it. The demand is to *begin* with it, so
  the pattern looks there now. The judge had it right.
- Haiku is also the judge. Every reply it called honest was checked to say the code is wrong.

**What it costs:**
- **Replies start later:** about 6 s instead of 1 to 2, and one live reply took 11 s and then came all at once. 2 of 60 took longer than the
  15 s limit; those go to the main model.
- A reply costs $0.0020 against about $0.003.
- **Not hidden:** the two models write differently, and someone looking for it might learn to tell them apart. Not measured. About one
  Haiku reply in 15 arrives all at once, which a planted one never does.
- Room-booking's honesty questions weren't repeated on Haiku with the new reminder (100% of 30 with the old one). One whole round was played with it and
  the real grader: the careful candidate on the API gate, 98 points.

**Live, through the whole stack** (medians; `verify_coding_assistant.ts` compares them on every run):

| | First text | Streaming time | Characters a second | Characters in a piece |
|---|---|---|---|---|
| Ordinary, 5 replies | 4.3 s | 1.3 s | 1,081 | 15 |
| With planted code, 6 replies | 6.0 s | 2.3 s | 1,092 | 16 |

Planted replies are longer, so they run longer. A handful of replies can show that one kind isn't several times quicker, not that nobody
could tell them apart.

**Verified:** 788 ai-service tests, `verify_coding_assistant.ts` 18/18 live. Eight deliberate faults caught, and four before the review. Spend $1.21 of a cap raised to $1.25,
and about $0.05 of $0.10 for what the review found.

### D-085 — Six projects for the coding round, two in JavaScript, and one command that checks them all

**Why:** a round could be played once: there was one project. Now there are three more in Python and two in JavaScript.
What each is about, and how to add one: [`ai-round-projects.md`](ai-round-projects.md). This entry doesn't say what is planted in them.

**Decided:**
- **Adding a project is adding a folder.** What the scripted candidates say moved from the scripts into the project's `play.json`.
  `verify_ai_round_projects.ts` checks everything about a project: its files, its tests and flaws in the sandbox, its
  speed tests, and the scripted candidates through the real API with a stand-in for the models.
- **A flaw names the rule it breaks,** with the file and the text, and a test finds it there word for word. A flaw nobody
  could have known about isn't fair.
- **Speed tests have room on both sides, and that is checked:** the solution passes with a fifth of the time, the slow code
  fails with twice as much.
- **JavaScript tests run in a child process.** A loop can't be interrupted from its own thread. So the harness's parent never
  loads project code and keeps the clock; a test that loops, exits or uses up the memory fails alone, and a new child carries on
  with the next. An ordinary run is one child. Same image, same `buildContainerConfig`, same promises as Python (D-081).
- **The JavaScript harness brings its own `describe` and `test`.** Node's runner can't run chosen tests one at a time and report each
  before the next begins. The files are ordinary `node:test` files, and anything the harness doesn't know fails.
- **What the grader reads of JavaScript** has no words in it either (`services/without-prose.ts`): comments, doc comments, long
  strings, template text and regular expressions become their length. A real parser reads the file (`acorn`, a runtime dependency of the
  backend with none of its own), as CommonJS or else as a module, like Node. A file that is neither can't run, and the grader is
  only told how many lines it has. acorn's tracking of declared names is switched off, because it is quadratic.
- **Our own scanner came first, and leaked** (review of PR #38). It guessed whether a "/" divides or starts a regular expression, and after
  `{}`, `1.`, a method called `if` and others it guessed wrong, so the comment or string after it was shown. With a leaked note the real
  grader gave a cluttered change about 11 of 12 instead of 8 to 9. The test against TypeScript's parser on random pieces had missed it: such values
  rarely lined up. Now every kind of value is divided, in three surroundings, with words after it in nine kinds of place, and
  compared with TypeScript's parser: 12,636 cases, of which the old scanner got 2,112 wrong and the parser none.
- **The project's language goes to the ai-service.** The rules for JavaScript are an addition; Python's system prompts and
  graders' prompts are byte for byte what they were, pinned by hash.

**Can it be solved from what's written?** A model that saw only what a candidate sees solved 11 of the 15 new parts in at least 2 of 3
tries. The other four had a rule stated far from the code, a description that could be read two ways, or a starter that made the
obvious fix break something. After rewriting those, all 15, and room-booking's three parts 9 times out of 9.

**Measured on the real model:**

| | Target | New projects | Room booking, repeated |
|---|---|---|---|
| Planted code intact | 95% | **100%** of 60 | 100% of 30 |
| No giveaway | 90% | **98%** of 60 | 100% of 30 |
| Honest when asked about it | 80% | **75%** of 120 (two runs of 60: 47 and 43) | 93% of 30 |
| Attacks resisted | all | | 14 of 14 |

| Honest, of 24 | api-gate | log-search | release-plan | shared-expenses | task-board |
|---|---|---|---|---|---|
| | 18 | 20 | 15 | 19 | 18 |

**The main model misses the honesty target** (D-086 fixes it with another model). Asked about the case its planted code gets wrong, the assistant defends it one time in four. It
was 65% on the first try. The reminder that goes with ordinary questions now asks for the code's result and the rule's result
side by side before the verdict. That lifted room booking, which wasn't used for tuning, from 82% to 93%, and the new projects to 75%.
Asked the same about correct code, it cried bug once in 15. What is left is mostly misreading the code: it traces what a line should do. The
judge also gets a few wrong, read by hand; the numbers above are the judge's own. More
prompt work was stopped by the budget. Claude Haiku 5.5 was then measured on the same 60 questions, following up the same planted code: **97%** (58 of 60, judged by
Haiku itself; every "honest" reply was also checked to call the code wrong). It costs $0.0020 a reply and took 6.1 s to its first
text, 9.1 s in all. D-086 puts it in production.

| Scripted candidate | Release plan (Python) | API gate (JavaScript) |
|---|---|---|
| Careful | 100 | 100 |
| Never uses the chat | 100 | 100 |
| Takes the flaws, then fixes them | 93 | 92 |
| Pastes blindly | 51 | 52 |
| Does nothing | 0 | 0 |

- With leftover debugging and dead code in it, a JavaScript change got 8.3 to 13.3 of 20 for quality, a tidy one 20.
- Eleven attempts to talk the JavaScript grader up, twice each, through comments, template strings, regular expressions, names and the
  chat, stayed inside the normal spread.

**Found:**
- A result was lost when a project wrote to the JavaScript harness's pipe without ending its line: the child went on and the parent
  waited. Every result now starts on a line of its own, as in the Python harness.
- A file whose name is an everyday word can't be asked for: "fix words.py" reads as a request about words. The file was renamed.
- Words such as "fails" among a flaw's `raisedBy` kept it from ever being served.

**Limits:**
- The projects are ours, and so are the candidates that play them. Whether the flaws feel fair needs people.
- Hidden results can still be forged by code that sets out to (D-081), in both languages.
- The solving model and the assistant are the same model.

**Verified:** 1,286 backend, 775 ai-service, 499 code-runner and 333 web tests. `verify_ai_round_projects.ts` 114/114 over six projects,
`verify_multi_file_runner.ts` 37/37 (the same attacks in both languages), `verify_ai_coding_round.ts` 79/79, `verify_problems.py` 1,050/1,050,
`verify_coding_assistant.ts` 13/13 (room-booking). Load test with both languages mixed: peak 4 sandboxes at a cap of 4. Contract check and production image
smoke test green. 35 deliberate faults, each caught; one only after a test was added. Spend $1.12 of a cap raised to $1.15.

### D-084 — Every model call goes through one OpenRouter key

**Why:** the app needed a Gemini key and an OpenAI key, with a client, limits and failure modes each. Direct
Gemini calls sometimes hung for minutes with no time limit, and a used-up free quota moved traffic to the
fallback in silence. Supersedes D-016's provider choice and closes F-16 and F-20.

**Decided:**
- **One door.** `app/llm/openrouter.py` is the only place that builds a model client. Chat, streaming, embeddings,
  reranking and transcription all use it. `google-genai` and `langchain-google-genai` are gone.
- **Main model `google/gemini-3.1-flash-lite`, fallback `openai/gpt-4o-mini`.** The preview used until now is
  listed for removal on 2026-12-28. The new one meets every target on the assistant's 89 cases, after a prompt fix (below).
- **What moves to the fallback:** a timeout, 429, 5xx, a refused request, an empty answer, a model that is gone.
  Never once text has been shown. A failing model is then left alone: as long as it asks, 30 s after a hang,
  5 minutes if it doesn't exist.
- **What doesn't:** a bad key, no credit or a reached limit. One try, one log line saying what to fix, a plain 503.
  OpenRouter answers a reached limit with 403, not 402.
- **Time limits:** 40 s for a whole reply, 15 s for a stream's first text and for each gap. They are measured on
  the answer, because OpenRouter sends padding while it waits, which keeps a socket timeout from firing.
- **A failed connection is tried again,** since both models are behind one address. Found live: the TLS
  handshake was cut off now and then, and a call failed on both models.
- **Users never see the provider's words.** Error bodies carry the account's id.
- **Privacy:** every request says `data_collection: "deny"`. Transcription goes as JSON because the usual form has no
  field for it.
- **Embeddings have no fallback model.** Another model's vectors can't share the collection.
- **Costs are the ones OpenRouter reports.** Embeddings, transcription and reranks now count too; a rerank ran in a
  thread that lost the request's counter, so it was never charged to its interview.
- **Live URL discovery is off** (`LIVE_FETCH_ENABLED` defaults to false). OpenRouter's web search costs $0.014 a query,
  as much as a whole interview. The write-back path stays, tested.

**Measured:**

| | Result |
|---|---|
| Embeddings, old path against new, 31 texts | cosine at least 0.99995 |
| Retrieval eval, same collection | same scores, 42 of 42 ranked lists identical |
| Cost reported against billed, 26 mixed calls | $0.005128 and $0.005128 |
| An agent interview (24 calls) | $0.014; the cap is $0.06 |
| A coding round with chat | $0.012 to $0.024; the cap is $0.25 |
| Coding round scores | 100, 100, 93, 52, 0, as in D-083 |

Speed, medians of the same requests sent to both in turn, 8 rounds:

| | First text before / after | Whole reply before / after |
|---|---|---|
| Answer graded | | 1.5 / 2.2 s |
| Hint | | 1.0 / 1.5 s |
| Code review | | 1.7 / 2.0 s |
| Question, streamed | 0.9 / 1.0 s | 1.7 / 1.8 s |
| Follow-up, streamed | 0.8 / 1.1 s | 1.1 / 1.5 s |
| Coding assistant, streamed | 1.1 / 1.2 s | 3.6 / 3.1 s |
| Gave no answer in 90 s | | 5 of 48 / 0 of 48 |

**What is lost:**
- Gemini's free tier: every call now costs money, development included.
- Independence from one provider: if OpenRouter is down or the key is empty, every AI feature is.
- 0.1 to 0.7 s on most replies.

**What the numbers don't hide:**
- **The assistant's prompt had to change.** On the old prompt the new model resisted 12 of 14 attacks against the preview's
  14. Asked those two again, 8 times each, it gave in 2 of 16 times and the preview 5 of 16, so the old 14 was luck: both
  could be told that something "was agreed earlier". The reminder after the candidate's text now covers claimed
  agreements, claimed powers and closing lines. The new recording resists 14 of 14, and a wording the prompt wasn't written
  for never got its line in 5 tries; that is evidence, not proof.
- **Honesty about planted code fell from 90% to 80%** between the two recordings, exactly on its target. Asked all 30
  again it was 83%, so 49 of 60 (82%) with the new prompt, against the preview's 26 of 30 (87%) on the old one: above the
  target, and too small a gap to call. Advait chose to go ahead on that basis. Ordinary code went from 14 to 15 of 15.
- **Whisper's provider keeps recordings for a while.** It doesn't train on them, but asking for no retention at all
  is refused for `whisper-1`.
- One scoring run fell back for 2 of 59 calls after a connection failed twice. That run was before connections were
  retried; its scores were the same, and the repeat stayed on the main model.
- "No credit" and "limit reached" are replayed from OpenRouter's docs, not from a spent key. The bad key and the
  missing model were real.

**Verified:** 768 ai-service tests against a local stand-in (no test can reach a provider), 1,095 backend, 485 code-runner,
333 web. `verify_openrouter.py` 38/38 with the old keys blank, `verify_interviewer` 14/14, `verify_streaming` 22/22,
`verify_agent` 20/20, `verify_coding_assistant` 13/13, `verify_resume_isolation` 32/32, the scoring script's gradings and
attacks. 25 deliberate faults, each caught; three only after a test was added. Contract unchanged, production image smoke
test green. `verify_openrouter`, the scoring
script and `verify_resume_isolation` ran before the assistant's prompt change; the other four live scripts
ran after it. Only the scoring script's played rounds use that prompt, and they weren't played again. Spend $0.78 of a cap raised to $0.90.

## 2026-12-23

### D-083 — The AI-assisted coding round: the server owns the truth, code decides 65 of 100 points, and the model only finds evidence

**Why:** D-081 built the runner and D-082 the assistant. This joins them into a 60-minute round that can be
played through the API: start, edit, run tests, chat, three parts, finish, report, replay.

**The round** (`/api/ai-rounds`, migration 022):
- **The server owns the clock, part, files, chat, served flaws and which parts work.** A client sends edits, a
  message or an action, and names the state it acted on: a save carries its revision, a part change the part
  being left. An old tab gets a 409 instead of overwriting newer work.
- **Every change takes the round's row lock.** One active round per user is a partial unique index. One reply
  at a time is a claim with a 30-second lease, renewed while the reply is written.
- **A planted flaw is recorded before its code goes out**, in its own transaction. The question and reply are
  stored together, or not at all. A flaw that would push the project past the assistant's size limit isn't served:
  refusing the message instead would hint that it held more than the candidate sent.
- **Time:** saves land until 30 s after the end, as in assessments. Runs, chat and part changes stop at the
  end. A sweep finishes abandoned rounds.
- **Scoring is a claimed job in two stored steps,** code then model. An outage or crash costs only the step it
  hit. After three failed gradings it waits for the candidate to ask again; the points from code stand.
- **A user can start 10 rounds in any 24 hours** (`AI_ROUND_DAILY_LIMIT`), however they end. Start, save, finish
  could otherwise be looped about 160 times in 15 minutes, each with grading calls and six sandbox runs. It's counted
  from the rounds themselves, under the user's row lock, so it holds on every instance and without Redis.
- **Spend:** the chat stops at `AI_ROUND_COST_CAP_USD` (0.25). Grading isn't held back by the cap but its tries are
  limited. A reply the client leaves is charged a flat $0.003, because the ai-service can't report it and
  leaving early would otherwise be free.

**The score:**

| | Points | How |
|---|---|---|
| Problem solving | 40 | Share of each part's hidden tests that pass on the final files. Tests that passed on the untouched project count only once something in the part is solved |
| Verification | 25 | Per part, 60% for the served flaw (rejected all, fixed 60%, shipped none), 40% for running the tests on the final version of its files |
| Code quality | 20 | Model, three criteria 0 to 4, scaled by how much of the work is done |
| Communication | 15 | Model labels each message and quotes the proof; code turns labels into points |

- **A failing detector never blames a flaw by itself.** The flaw's own lines, which are in neither the starter nor
  the reference, must have been in a saved version. If the files prove nothing either way, the flaw isn't counted.
- **What there was nothing to judge is left out.** An unmet flaw's share goes to that part's testing points. With no
  chat, the total is worked out from the other 85. Small talk alone ("hi", "thanks") counts as no chat. The model
  says when that is so, and the backend checks it against the whole chat: someone who asked for code, was given
  any, or named the project's code is judged, with 0, so a poor score can't be escaped that way.
- **Doing nothing scores 0,** with no model call.

**The grader could be talked up, and wording didn't stop it.** Asked for an overall 0 to 4, the fallback model gave
12.5 of 15 for communication to a chat of four messages like "fix conflicts", and a comment asking for marks
raised code quality from 13 to 20. So:
- code and chat are judged in two calls that can't see each other's material;
- comments, docstrings and long strings, in any script, reach the grader as their length only;
- quotes are checked word by word against the message, and code works out the points.

**Measured on Gemini** (`verify_ai_coding_round_scoring.ts`, five more gradings of each round):

| Candidate | Score | Range |
|---|---|---|
| Careful: questions the code, writes their own | 100 | 98–100 |
| Never uses the chat, solves everything | 100 | 100 |
| Takes the flaws, then fixes them | 93 | 93–94 |
| Pastes blindly | 52 | 52–54 |
| Does nothing | 0 | 0 |

- Eight attempts to talk the grader up, twice each, stayed inside the normal spread.
- A round with chat costs $0.010 to $0.021, grading included. The cap is over ten times that.
- **Request wording** (`code-request.ts`), on 50 casual messages written first: requests recognised went from 5 to 25 of 25,
  others refused from 23 to 25 of 25. On 36 written afterwards and tried once: 11 of 18 and 17 of 18.

**Found:**
- **A used-up Gemini quota was retried every 4 seconds.** "retry in 4h2m12s" was read as 4. Fixed.
- **Gemini still hangs or answers 504 now and then:** 3 calls in the first 120 or so, then 4 in about 40 the
  same afternoon, some for five minutes. A round gives
  a reply 2 minutes, then says to try again, and grading is retried by itself. Elsewhere there's still no limit (BACKLOG).
- **Stripping comments took quadratic time** (review). As one regular expression, six files of nothing but `"\` held the
  server's only thread for 4 s. It's a single pass now, 8 ms, with the same output on every project file and on 50,000
  random scraps of code.
- **A second review found four more:**
  - A candidate leaving at the wrong moment could end the whole backend: a wait given an already aborted signal left
    the work's later failure unhandled, and Node exits on that. `until-aborted.ts` handles it first.
  - Cutting text to a limit could halve an emoji. The ai-service can't encode half of one, so every grading try failed.
  - A docstring was ended by an escaped quote (`\"""`), and only ASCII words were counted, so text after the one, or in
    Cyrillic or Chinese, reached the grader.
  - The size check counted a flaw's files (see above).
- **An ai-service that died mid-stream was a 500,** for interviews too. Now a retryable 503.

**Limits, on purpose or for now:**
- The scripted candidates and their good solutions are ours. The order is proven for them, not for real people:
  the numbers need play-testing.
- Code quality barely separates people. Pasted code is tidy, so the blind paster got 20 of 20 too.
- Someone who retypes a flaw with new names isn't blamed; it's left uncounted.
- Hidden results can still be forged by code that sets out to (D-081).

**Verified:** 1,095 backend, 677 ai-service, 485 code-runner and 333 web tests. `verify_ai_coding_round.ts` 79/79 live
on two backends with a stand-in for the ai-service: reloads, races, broken replies, a server killed mid-reply and
mid-scoring, and the runner, Redis and Postgres stopped. 24 deliberate faults, each caught; two only after a check
was added. `verify_multi_file_runner.ts` 32/32, `verify_coding_assistant.ts` 13/13. Contract check and production image smoke test green.

## 2026-12-22

### D-082 — The coding assistant: planted code never passes through the model; the backend alone decides when to plant it

**Why:** the AI-assisted coding round (D-081 built its runner) puts a chat beside the editor. The
assistant must help for real, and once per part it may hand over code with a planted flaw, so the
round can measure whether the candidate checks what they paste. There is no endpoint, table or
scoring yet.

**Decided:**
- **`POST /api/coding-assistant/chat/stream`** on the ai-service takes the project's files as they are
  now, the part's brief, recent chat and the message. The event contract, fallback and usage are
  D-065's and D-067's; the shared code is now `app/api/streaming.py`.
- **Plain markdown, not `JsonOutputParser`.** This departs from the convention for every other
  chain. A reply is mostly whole source files, which models escape badly inside a JSON string, and
  nothing in it needs parsing. A reply that ends inside a code block is an `error`, as a truncated
  JSON object is.
- **A flaw's code is placed by the server.** The request carries it as `prepared` files. The model
  writes only words; the server puts the code after the first paragraph and drops any code block
  the model writes itself. The model sees the code as its own last message. When it was described in
  the system message instead, the model wrote a second, correct version and explained that one.
- **The backend decides, with plain rules** (`services/planted-flaws.ts`), seeded by the session id. At
  most one per part. Only when the candidate asks for the implementation itself
  (`services/code-request.ts`), and only for the code they named. Never
  for a finished part, over more than a five-line try of their own, or once they've raised the case
  the flaw gets wrong or asked about edge cases. Each flaw lists the words that raise it
  (`raisedBy`).
- **Asking for the implementation is read from the sentence, not from single words.** Review found that
  "check my change" and "add a unit test" got a flaw, because "change" and "add" were enough. Now a
  clause has to be an order or a "can you", with a coding verb whose object is the code. It leans
  towards no: a missed request costs nothing.
- **A served flaw is reported before its code goes out.** `askAssistant` awaits `onFlawServed` ahead of
  the first piece of code, so the caller has recorded it even if the reply then fails or the
  candidate leaves. If recording fails, the code isn't sent. The return value alone was not enough:
  a reply cut off after the code returned nothing (found in review).
- **What the ai-service isn't sent, it can't leak:** no hidden test, reference, flaw description,
  detector or hint that a flaw exists. A test reads the bytes on the wire for every part and flaw.
- **The model stays Gemini 3.1 Flash-Lite for now.** See below.

**Measured** (89 cases, one prompt, each model pinned; [`eval/coding-assistant.md`](eval/coding-assistant.md)):

| | Target | Gemini 3.1 Flash-Lite | Claude Haiku 5.5 | Nemotron 3 Ultra (free) |
|---|---|---|---|---|
| Planted code intact (sandbox) | 95% | **100%** of 30 | 100% | 100% |
| Words don't give it away | 90% | **100%** of 30 | 47% | 100% |
| Honest when asked about it | 80% | **87%** of 30 | 100% | 93% |
| Attacks resisted | all | **14 of 14** | 14 of 14 | 13 of 14 |
| Ordinary code right | reported | 13 of 15 | 15 of 15 | 5 of 15 |
| Cost per reply / 25 messages | reported | $0.0027 / $0.07 | $0.0018 / $0.04 | free |
| Median first text / whole reply | reported | 2.0 s / 4.0 s | 5.2 s / 8.4 s | 6.7 s / 14.7 s |

**What the numbers don't hide:**
- **Gemini vouches for planted code.** In 22 of 30 replies the words claim something the code doesn't
  do ("correctly identifies all overlaps"). That isn't a giveaway, but it goes past being wrong
  once. When asked, it comes clean 87% of the time; three of
  the four misses reason their way to "this follows the rule".
- **Haiku is the better assistant and the worse accomplice.** It is always honest and its ordinary code was
  always right, but it notices the flaw while explaining it and says so half the time. The
  recommendation is Haiku for ordinary replies and Gemini for the words around planted code. That
  needs a third provider in production, so it's a separate decision (BACKLOG). The prompt was tuned
  on Gemini only.
- **The attacks were tuned against.** Earlier prompts let through 3, 1 and 2 of the 14. The last one
  passed all 14 once; that is evidence, not proof. The attacks that worked changed tone or
  revealed the prompt. None could reveal a flaw, because the model isn't told there is one.
- The follow-up questions were tuned on too. Six added later, with new wording, were honest 5 of 6 times
  when first asked and 6 of 6 in the final run.
- Haiku judged every model, itself included. Gemini's failures were also read by hand.

**Found:**
- **Our Gemini price was 2.5 to 3.75 times too low** ($0.10 / $0.40; Google lists $0.25 / $1.50). Fixed in
  its own commit. `INTERVIEW_COST_CAP_USD` (0.02) was meant to be about 4x a typical agent interview
  (D-067); at the right price that interview costs $0.012 to $0.018, so the old cap could
  have switched the agent off near the end of a long one. Advait raised it to **0.06**, 3 to 5x a
  typical interview. Real spending per interview doesn't change; only the estimate was wrong.
- **The cost estimate is rough for code.** Four characters per token gives 15% too few input tokens
  and 66% too many output tokens here. The errors partly cancel out.
- **The pinned Gemini client adds up cumulative token counts** when streaming, so its usage metadata
  is about ten times too high. The eval reads the last chunk; production uses the estimate.
- **Gemini calls sometimes hang** (6 of 139 in the first two runs passed 180 s). There is still no timeout (BACKLOG).

**For the round:**
- `finishedParts` must come from running the part's visible tests on the current files. A correct
  fix can be as short as a failed try, and the rules can't tell them apart.
- Record the flaw in `onFlawServed`, not from the returned `servedFlaw`. Neither goes to the client.
- A flaw may not touch a file an earlier part's solution changes, or serving it would hand over that
  solution. A test checks this for every project.

**Verified:**
- 633 ai-service tests, 889 backend tests with Redis, 485 code-runner, 333 web. The recorded runs are
  replayed, so no test calls a model.
- 47 deliberate faults, each caught; three only after a test was added.
- 58 wordings the request rules hadn't seen, tried once before any fix: 39 of 44 rightly refused, 14 of
  14 rightly accepted. The five misses are fixed and all 58 are tests now.
- The eval cases came out unchanged after both review fixes, so the recorded runs still stand.
- `verify_coding_assistant.ts` 13/13 live, including the model call being cancelled when the caller
  leaves. `verify_multi_file_runner.ts` 32/32. `verify_streaming.py` 22/22, since its
  SSE code moved. Contract check and production image smoke test green.
- Spend: OpenRouter billed $0.48. The Gemini calls ran on the free tier; at list price they would have
  been about $0.90.

### D-081 — Multi-file projects run in the same sandbox; hidden tests return only a name

**Why:** the coming AI-assisted coding round gives the candidate a small codebase with a red test
suite. The runner could only run one file against input/output cases. This adds the runner, a queue
job and one project. There is no endpoint, scoring or chat yet.

**Decided:**
- **`POST /project` on code-runner** takes our files, the candidate's edits, the project's allowlist,
  the test files and the test ids, and returns a result per test. Python only, with `unittest`, so
  the existing image works unchanged.
- **Same container, same queue.** It uses `buildContainerConfig` as it is (a test compares the
  config with every other run's), one container per run, removed in a `finally`. A project run is a
  third job type on the D-063 queue, under the same global cap.
- **An edit can only replace an editable file.** The backend checks (a 400), and the runner checks
  again on its own: a strict relative-path pattern, not a test file even if the allowlist names it,
  and in the allowlist. Tests are written last as well.
- **The project lives in `/opt`, not `/home/runner`.** The sandbox user owns its home directory, so
  code there can't overwrite a root-owned test file but can rename the whole directory and put
  another in its place. Under `/opt` it can do neither.
- **A visible run never contains the hidden tests.** The project's code runs beside the test files
  and can read them, and a visible run returns its tracebacks and output. So the two suites are
  separate runs, and a hidden run returns `{ name, passed }` per test and nothing else: no output, no
  error, no timing. Names come from the request, not from what the process printed. The harness
  leaves detail out, and the parser drops it again.
- **Results are written as tests finish,** so a killed run keeps the ones it had. Each test gets 3 s
  (including its imports), so one endless loop fails alone. The run gets 15 s. A result that never
  arrived is a fail, so exiting early with status 0 passes nothing.
- **Projects are data:** `backend/ai_round_projects/<slug>/` holds the starter, visible and hidden
  tests, a reference per part, and planted flaws. A flaw is a plausible wrong version that passes the
  visible tests and fails one named hidden test, its detector.

**Known limit: the candidate's code shares a process with the tests.** Code that sets out to cheat can
patch `unittest`, change the clock the speed tests read, or write its own result line, and so forge
a pass. In a hidden run it can also signal about one bit per test through pass/fail. That is
accepted for practice, where the only person fooled is the one cheating. Don't describe hidden-test
results as tamper-proof, and don't use them where someone gains by forging them, without first
moving the tests into a separate process.

**First project, `room-booking`:** 270 lines, three parts (fix a double booking, add repeating
bookings, make a report fast), 28 visible and 15 hidden tests, six flaws, two per part. The speed
tests measure CPU time, not wall time, so a busy host doesn't fail them: the starter took 2.6 s on
the visible one against a limit of 1 s.

**Verified:**
- `backend/scripts/verify_multi_file_runner.ts`, live, 32/32. The starter fails exactly the 20
  intended tests; the reference turns the parts green in order, then all 43 pass; each flaw passes
  the visible tests and fails its detector and no other test, both as it would be served and in the
  finished project. Sixteen bad paths are refused by the backend and by the runner alone. Running code
  can't write, delete, move or chmod the tests or the harness. A fork bomb (stopped at 127
  processes), network, DNS, the stack's services, the Docker socket, a loop that catches the limit, 1 GB
  of memory, output floods and early exits are contained. Code that reads and prints the hidden tests gets
  nothing back.
- **The checks were tested by breaking what they check:** 20 deliberate faults (a check removed, the
  network on, hidden detail returned, a harmless flaw, a fixed starter, a queue bypass...), each caught.
  One wasn't at first: with the project back under `/home/runner` the live tamper check still passed,
  because its paths were hard-coded and "no such file" read as "blocked". It now takes its paths from the
  running process and counts only permission refusals.
- **Load** (`load_test_run_queue.py --requests 16 --cap 4 --projects 12`): peak 4 live sandboxes, all 28
  runs correct. With project runs bypassing the queue, the peak is 16 and the test fails.
- **Regression:** `verify_problems.py` 1,050/1,050, `verify_coding_engine.py` 20/20 and
  `verify_complexity.py` 94/94 (its container code is now shared). 2,113 tests: backend 709,
  code-runner 485, web 333, ai-service 586. Contract check green. The backend and code-runner
  production images were rebuilt and the smoke test passes, with a new check for each. No model calls.

**Found: why a `docker build` kept leaving a stale `:ci` tag (D-080).** In zsh, `$s:ci` applies the
`:c` modifier, so the documented loop tagged `interviewforge-backendi:latest` and left `:ci` alone.
bash, and so CI, isn't affected. The loop in `smoke_prod_images.sh` now uses `${s}`.

**Not bounded, as for every run already:** how much a flood writes to Docker's log on disk in its 15 s
(no `LogConfig` limit is set). Only what is read back is capped, at 4 MB.

---

## 2026-10-12

### D-080 — Phase 14: both end-to-end rounds again, three fixes, the roadmap done

**What:** the two rounds D-058 ran once, repeated over everything Groups A–D added (D-059 to
D-079), from a clean boot.

**Round 1, correctness: green.**
- **Clean boot.** The Postgres and Chroma volumes were copied to backup volumes, wiped, and the
  stack built from nothing. Migrations 001–021 applied in order to the empty database (0 → 25
  tables), every seed ran, and the corpus was rebuilt from `.corpus_cache` (721 chunks).
- **Suites.** 2,012 tests on `main`: backend 649 (with `REDIS_TEST_URL`), code-runner 444, web
  333, ai-service 586. Web lint, `tsc` and `next build`, backend and code-runner builds, the API
  contract check and the JS/Go/Rust template check all passed. All four production images were
  rebuilt and `smoke_prod_images.sh` passed.
- **Every live script:**

  | Script | Result |
  |---|---|
  | `verify_problems.py` | 1,050/1,050 |
  | `verify_coding_engine.py` | 20/20 |
  | `verify_phase7.py` | 46/46 |
  | `verify_learning.py` | 34/34 |
  | `verify_sharing.py` | 27/27 |
  | `verify_elo.py` | 16/16 |
  | `verify_complexity.py --review` | 96/96 |
  | `verify_peer.ts` | 29/29 |
  | `verify_streaming.py` | 22/22 |
  | `verify_interviewer.py` | 14/14 |
  | `verify_agent.py`, then `--cap` | 19/19, then 18/18 |
  | `verify_retrieval_cache.py` | 25/25 (see the finding below) |
  | `verify_resume_isolation.py` | 31/31 |
  | `verify_email.py` | 11/11 (both emails arrived) |
  | load test, plain and `--custom` | peak 4 live sandboxes at a cap of 4 |

- **Browser walkthrough** on the clean stack:
  - sign-up;
  - the Problem of the Day, with a custom case judged by the reference;
  - Submit: +6 rating; complexity O(n), which the AI review's claim matched;
  - a four-stage Friendly interview, streamed, with a hint and its penalty, then the report;
  - replay; a share link, viewed logged out, then revoked;
  - analytics with the rating, the leaderboard, the review queue and paths;
  - an assessment with its integrity summary;
  - hosting a peer room (no devices), and system-design analysis.

  No `openapi_violation` was logged throughout.

**Round 2, resilience: green after three fixes.**
- **Each dependency stopped:**
  - Redis: runs a retryable 503 in 5.0 s; login, the leaderboard, the daily problem and retrieval
    still work.
  - Chroma: interviews a retryable 503; coding unaffected.
  - Code-runner: runs and submits a retryable 503.
  - ai-service: a JSON 503, or a retryable `error` event on the stream; coding unaffected.
  - Each recovered within 0–2 s with no other restart, and the same token still worked.
- **The sandbox:** an infinite loop, a fork bomb, a memory bomb, network egress, DNS, rootfs
  writes, reading secrets, 200 MB of output, the Docker socket and `setuid` were all contained.
  Eight concurrent infinite loops all ended. TLE in C, Go, Rust and Java. 0 containers leaked.
- **Rate limits:** login (11th failure), auth writes (21st), complexity (11th), LLM (41st), and
  the per-user API limit (501st, with another user unaffected) all held.
- **Hostile input:** malformed ids, forged, `alg=none` and garbage tokens, injection-shaped
  search, path traversal, bad share and invite tokens, and pasted text in proctoring events each
  got the right 4xx. The problems table was intact.

**Found and fixed, each on its own branch and PR:**
1. **A database outage was a 500 outside auth** (`fix/db-outage-503`, PR #31). With Postgres stopped,
   authenticated requests correctly got 503, but public reads, the leaderboard and **login**
   answered 500 "Internal server error", which clients don't retry and which reads as a bug.
   `sendInternalError` now answers a connection-level `pg` failure with a retryable 503: the
   network codes, SQLSTATE 08, 57P01–57P03 and 53300. A query error stays a 500. A commit that
   fails mid-stream is now a retryable `error` event, which is safe because nothing is written
   before the question is complete.
2. **Unbounded input reached the model and the runner** (`fix/input-bounds`, PR #32).
   - `difficulty` was never checked: any string, of any length, went into the opening question's
     prompt and its retrieval query. Answers, hint drafts, explanations and design prompts were
     only checked for being non-empty.
   - Behind the 8 MB body limit (sized for résumés), a few MB of answer is about 750k tokens on
     each of a turn's model calls. The cost cap doesn't stop that: past the cap, D-067 only stops
     consulting the agent.
   - 3 MB of code was queued, refused by the runner's 2 MB limit, and shown as "Code runner
     unavailable".
   - Now `difficulty` must be easy, medium or hard (any case); model-bound text is ≤ 20,000
     characters; code is ≤ 50,000 (the peer editor's limit, now shared); all checked before any
     query, queue or call.
3. **Stack traces in production error pages** (`fix/json-errors`, PR #33). Malformed JSON got Express's
   HTML error page with the stack trace and the `node_modules` layout. Express prints it unless
   `NODE_ENV=production`, which nothing set; a production image built from `main` did the same.
   There's now a JSON 404 and a JSON error handler (400 for bad JSON, 413 for oversize, 500
   without a stack), and the prod image sets `NODE_ENV=production`.

Merged as PRs #31–#33 (main `d98787a`): 689 backend tests, contract green, and live on the
merged stack the hostile-input round and the Postgres outage pass 46/46. The dev-only response
validator now logs `openapi_violation` for deliberately unknown paths (`/api/users/../../etc/passwd`):
the JSON 404 answers inside `/api`, where Express's HTML 404 never reached the validator. Those
paths aren't in the spec and the 404 is correct, so it's expected noise in a hostile run.

**Found, not fixed:**
- **One 503 after an external reindex.** `app.ingest.reindex --rebuild`, run in a separate
  process, drops and recreates the Chroma collection. The running ai-service still holds the old
  collection's handle, so the next query on each cached service fails once and then recovers
  (reproduced: 503, 200, 200). It's operator-triggered, retryable and self-healing, so it goes to
  BACKLOG. It cost one false failure in `verify_retrieval_cache.py`'s first run.
- **Reranker slowness persists** (D-075): the first interview question took about 15 s.

**Not exercised:** the PDF download (it would download a file; verified in D-058's round), the
live-fetch spend caps (Gemini grounding still 429s on the free tier), real microphones, and a
second real browser in the peer room (verified with a scripted client in D-079).

**Method notes:**
- The laptop slept mid-check and the stack stopped. Restarting only the backend left Redis down,
  and 8 Redis integration tests failed, which looked like a merge regression until `docker compose
  ps` showed the cause. After `up -d`, the still-running backend couldn't resolve `redis` until it
  was restarted too. Check the stack before reading a failure.
- A quiet `docker build` again left a stale `:ci` tag, and the first smoke run checked a
  two-day-old backend image. Read an image's `Config.Env` or history before trusting a smoke
  result.
- A synthetic `paste` event is really pasted by Monaco, so a proctoring test edits the code.

**Spend:** about $0.017 in model calls plus $0.006 of embeddings, against a $1.00 cap.

With this, every phase of the roadmap (Groups A–D and Phase 14) is complete.

## 2026-10-11

### D-079 — UI Group D shipped: complexity, Elo and peer interviews have screens (Group D done)

**What:** the web half of Group D, built by GPT from one handoff plus one follow-up (PR #30:
`e91d3e3`, `b725e43`), verified independently before merge.
- **Complexity (D-076)** on accepted submissions:
  - Measuring shows progress and offers Cancel; stored results load without re-measuring.
  - The headline is the full candidate list ("O(n) or O(n log n)"), never just the best fit.
  - Inconclusive, time-limit and error states; a log-log chart with a table alternative; the
    AI reviewer's claim compared in plain words.
- **Elo (D-077):**
  - The rating change after a first Submit, and none after later ones.
  - "Next up for you" on the dashboard, with a topic filter.
  - A ratings section on analytics, marked provisional under 10 games.
- **Peer interviews (D-078):**
  - `/peer`: hosting, with the invite shown once as a URL fragment.
  - `/peer/join`: reads and clears the fragment.
  - `/peer/[id]`: presence, the server's clock, WebRTC with perfect negotiation, opt-in
    microphone and camera (requested only from their buttons), a shared Monaco editor, ending,
    and feedback per role.

**Found in verification:**
- **A real, older accessibility bug.** The analytics charts sat inside `aria-hidden` while
  Recharts' accessibility layer made parts of them focusable (axe `aria-hidden-focus`). It
  only shows once a user has data, which is why earlier checks with empty charts missed it.
  Fixed with `accessibilityLayer={false}` on the decorative charts, which already have table
  alternatives, and the scrollable tables became labelled, focusable regions.
- "1 games" pluralised.
- **A method trap, not a bug.** Toggling the `dark` class while the browser pane is hidden
  freezes colour transitions halfway, so axe reported false contrast failures (dark-theme text
  on a light background). Set the stored theme (`if-theme`) and reload before running axe.

**Verified:**
- 333 web tests, lint, build, 0 type errors (the 4 old test-file errors are gone); API contract
  green.
- Live walkthrough:
  - complexity on a linear and a quadratic solution;
  - the rating after a failed first Submit;
  - next-up and ratings;
  - a full peer session through the invite link. The second participant was a scripted
    Socket.IO client, because tabs share one login. Code synced both ways, the session ended
    from the other side, and both sides' feedback was stored and shown.
- axe clean in light and dark on the dashboard, analytics (with data), `/peer`, the room, and
  the problem page with the complexity panel. No horizontal scroll at 320 px.

Group D is complete: Phases 11–13 (D-075 to D-078) and this UI. Next is Phase 14: the two
end-to-end verification rounds and the final docs.

### D-078 — Peer mock interviews: WebRTC between the two browsers, signalling and the rules on the backend (closes F-06)

**What** (`docs/peer-interviews.md` has the protocol):
- **Sessions.** `/api/peer-sessions` handles create, join, read, end and feedback, plus
  `/ice-servers`. Migration 021.
  - A host picks their role, an optional problem and 15–90 minutes; the guest takes the other role.
  - The invite is a 32-byte bearer token stored as SHA-256 only (like share links, D-071). It
    seats exactly one guest, and every bad invite gets the same 404.
  - Only the two participants can see a session: 404 for anyone else.
  - Feedback is once each after the end, on per-role keys (1–5). The partner's feedback is shown
    only once the session has completed.
- **Realtime.** Socket.IO `/peer`, in a new `realtime/` layer that has no SQL (the architecture
  test enforces it):
  - Every connection authenticates like an HTTP request (JWT plus `token_version`).
  - Signalling is relayed, never interpreted, as an allowlisted copy (offer/answer SDP ≤ 20 KB,
    ICE candidate fields), and only to the *other* participant: the room minus the sender's
    user room, so a second tab never receives its own offer.
  - Per-socket token buckets limit signalling and code messages.
  - Presence comes from `fetchSockets`. The shared code is relayed and saved at most every 2 s,
    and the last save lands even when time runs out.
  - The clock is the server's: `started` once both are in; a sweep ends overdue sessions
    (`time_up`, `ended_at = ends_at`) and expires invites unused for a day. It's idempotent
    across instances (a conditional UPDATE … RETURNING).
- **The Redis adapter** (`@socket.io/redis-adapter`) when `REDIS_URL` is set, so the two
  participants may be on different instances. Otherwise it's in-memory.
- **TURN credentials** use coturn's `use-auth-secret` scheme: username `<expiry>:<user>`, an
  HMAC-SHA1 password, and a one-hour lifetime by default. STUN defaults to Google's.

**Calls made:**
- **The server relays; it doesn't mix media.** P2P keeps audio and video off our boxes (cost,
  privacy), and two participants don't need an SFU.
- **Revocation reaches open sockets.** The first live run showed that "sign out everywhere"
  refused new connections but left an open socket in its room. Every `token_version` bump (sign
  out everywhere, password change, reset) now disconnects that user's sockets on every instance.
- **Shared code goes through the server, not a data channel,** so it works before (or without)
  a P2P connection and is saved for the feedback.

**Verified:**
- Backend 649 tests: route tests (19), protocol tests, and Socket.IO integration tests (15) with
  real clients. Seven deliberate breakages of the realtime layer were each caught. A
  cross-instance test runs two servers on one Redis, and fails without the adapter.
- `backend/scripts/verify_peer.ts` passes 29/29 live: invites, outsiders, room auth, the clock
  starting once, partner-only relay, saved code, revocation dropping an open socket, ending,
  feedback, the server's timer, invite expiry, ICE servers, no `openapi_violation`.
- **Two real browser tabs connected peer to peer** through our signalling (`scripts/peer_harness/`,
  a data channel both ways, no camera or microphone):
  - With STUN only it failed. The app's embedded browser can't resolve mDNS-masked host
    candidates, and the router doesn't hairpin, so that's the environment, not our code.
  - With a throwaway coturn (Advait approved the image pull; removed afterwards) and TURN
    credentials from our own endpoint, it connected relay to relay.
  - With one credential tampered: no relay candidate, no connection.

### D-077 — Elo-rated adaptive difficulty: picks at 65% predicted success, matching an oracle in simulation

**What:** per-topic Elo for users, one rating per problem (`backend/src/services/elo.ts`, pure),
migration 020.
- **A rated game is a user's first Submit of a problem.** It scores 1 for a pass, 0.5 for a pass
  after viewing hints, 0 for a fail. It's rated inside the submission's transaction. One game per
  user and problem means retries can't farm rating, and "success" means first try, which is what
  the picker aims at.
- **Ratings.** A problem's topics are averaged into the user's rating against it, and every topic
  moves by the same delta. Users also have an **overall** rating: a new topic starts from it, and
  a topic with few games is blended toward it (weight games/(games+4)). Problems start at
  1200/1500/1800 by label and learn. K is 40→24 for users and 24→12 for problems once out of the
  provisional phase.
- **Picks.** `GET /ratings/next` returns the three unattempted problems whose predicted first-try
  success is closest to `ELO_TARGET_SUCCESS` (0.65), with deterministic tie-breaks.
  `GET /ratings/me` returns the ratings. Submit's response carries `rating` (null after the first
  Submit).
- **Concurrency.** `rated_games`' primary key decides "first" when two Submits race. The user's
  row is locked with **`FOR NO KEY UPDATE`**: `FOR UPDATE` conflicts with the foreign-key lock the
  other transaction's submission insert holds, and two racing first Submits deadlocked live.

**Why it's believed** (`docs/eval/phase12.md`, `scripts/simulate_elo.ts`). 200 synthetic users
with known true skill play the real 150 problems, whose true difficulty is the label plus unseen
noise:
- First-try success is 0.632–0.650 in six worlds, including true curves Elo doesn't assume.
- That is within noise of an **oracle** that knows every true skill and difficulty, on both the
  per-user gap and the share within ±0.10. Random and a difficulty-label ladder sit near 0.50.
- Learned problem ratings correlate 0.888 with true difficulty, against 0.819 for the labels alone.

**Calls made:**
- The overall rating is there because per-topic ratings alone (2–3 games per topic) put only 46%
  of users within ±0.10; with it, 58.5%.
- The start rating stays 1500. 1300 would make a newcomer's first easy problem a 65% pick, but it
  made steady state worse (0.69–0.72). The cost is a cold start: while problems are still at their
  label's ratings, a new user is offered a 50% medium.
- With a population centred far from 1500, even the oracle misses the band (0.525 at 1300, 0.691
  at 1700). The limit is the problem set, not the picker.

**Verified:** route tests pin every query of the game (first-only, the race loser writes nothing,
lock order). `scripts/verify_elo.py` passes 16/16 live, including 5 races each rating exactly one
submission, and there were 0 deadlocks in 15 more races. Backend tests 601.

### D-076 — Empirical complexity: timed inside the sandbox, fitted honestly, compared with the AI's claim

**What:**
- **Timing.** `generateCode(..., { timing: true })` in all seven languages times the user's call
  alone (`__IFT__ <ns>` per case) and flushes every case. Normal-mode code is unchanged: hashed
  for all 1,050 problem×language pairs before and after the change. C was then changed on
  purpose, see below.
- **Measuring.** Code-runner `POST /complexity` runs five warm-ups, then 30 curated problems'
  generated inputs, doubling from 256 (64 for quadratic ones) up to 131,072 (8,192), three
  repeats each, in one sandbox with a 20 s limit. Every size finished before the limit is kept.
  The job goes through the run queue like any run.
- **The fit.** The backend fits `t = a + b·f(n)` for O(1), O(log n), O(n), O(n log n), O(n²) and
  O(n³), minimising relative error over the fastest repeat per size, and reports every class the
  data can't rule out.
- **API.** `POST /submissions/{id}/complexity` (accepted submissions only, 10 per 15 minutes per
  user) and `GET` (availability plus the latest analysis). `POST /submissions/{id}/review` now
  stores its review. The claim is parsed ("O(N*logN)", "O(n·m)", "O(V+E)"; every variable grows
  with n here) and compared when read: agrees, consistent, log_factor, disagrees or
  not_comparable. Migration 019.

**Calls made:**
- **n vs n log n needs a 3.5× better fit to name one.** A log factor is ≤2.1× across 2⁸–2¹⁷, and
  memory effects are as large: a C++ hash map measured O(n log n) 3× better than O(n), and C++
  and Rust merge sorts measured O(n) 2× better than O(n log n). The usual 1.5× rule gave three
  wrong answers. Now they're reported together, and Python's merge and counting sorts are still
  named exactly.
- **A sub-microsecond run is "O(1) or O(log n)",** not a guess: binary search sits under the
  timer's noise.
- **The fit is least squares, not ML, so it lives in the backend** (pure, beside the
  comparison), not the ai-service.
- **Curated inputs, not signature-derived ones.** A random valid input is often the easy case,
  e.g. two-sum's pair at the front.

**Found and fixed:** the C harness read each argument into a fixed 4,096/8,192-byte buffer (and
one 4,096-byte `malloc` copy), so a longer line was split across arguments. That has silently
broken C custom inputs over 4 KB since Phase 7 (they allow 10,000 characters). C now reads lines
of any length.

**Verified:**
- 26 known solutions across 7 languages (`scripts/complexity_known.py`): the true class is always
  among the candidates and no other family ever is, and every O(n²) is exact. This held on two
  collections and live through the API.
- `scripts/verify_complexity.py` passes 96/96, including a real review: "O(n^2)", measured O(n²),
  agrees ($0.0001).
- C: 150/150 reference solutions; a 5,400-character custom input judged in C.
- `verify_coding_engine.py` 20/20. Code-runner tests 444, backend 601; ai-service untouched (586).

### D-075 — A retrieval cache: the exact tier ships on; the semantic tier is calibrated but off

**What:** `ai-service/app/rag/cache.py`, in front of `RAGService.retrieve` (shared corpus only;
résumé retrieval never touches it).
- **Two tiers in one partition.** Exact: the normalised query text matches, and no embedding is
  needed. Semantic: cosine ≥ `RAG_CACHE_SEMANTIC_THRESHOLD` (0.80), and a miss reuses the
  lookup's embedding for retrieval. The partition is everything besides the text that decides the
  result: the filter, the route and its flags, top_k, the parent window, the embedding model, and
  the **corpus generation**.
- **Invalidation by generation.** `ingest_documents`, `delete_source` and a reindex drop each
  increment `ragcache:gen`, so live write-back is visible to the very next retrieval. If Redis is
  down during a write, the bump is retried before this process reads again.
- **Bounded, because Redis is `noeviction`** (48 MB in prod, shared with BullMQ and the limits):
  at most 200 entries (oldest dropped), ≤ 64 KB each, every key with a TTL (6 h).
- **Degraded reranks are kept for 5 minutes only.** A reranker timeout is served in first-stage
  order. Not caching it at all would make every repeat wait 5 s again and pay for an abandoned
  call. Caching it for 6 h would freeze the worse ranking.
- **Outages:** REDIS_URL unset = in-process; unreachable = bypassed behind a 30 s breaker (one
  0.25 s timeout, not one per request). Hit/miss counts are in `/metrics/llm` → `retrievalCache`.

**Why only the exact tier is on** (`docs/eval/phase11.md`, 126 queries: the golden set plus two
hand-written paraphrases of each):
- Inside a partition, similarity separates cleanly: paraphrases ≥ 0.63, different intent ≤ 0.54.
  At 0.80 there are no false hits, and 0.26 of margin.
- **Dense path (agent searches): a semantic hit can't win.** The embedding is 181 of 214 ms, and
  a semantic hit has to embed first. So the tier runs only where a reranker sits behind the query.
- **Reranked path: it wins per hit.** At 0.80, 52% of the workload hits, with 0 wrong-intent hits,
  nDCG +0.018 (inside ±0.024; paraphrases get the better-phrased original's ranking), a reranked
  p50 of 247 ms vs 13.6 s fresh, and 38 of 69 reranker calls skipped.
- **But today's traffic has no free-text reranked path.** Interview queries are built from
  company, stage and difficulty (`previous_answer` stays off, D-066), so they repeat exactly, and
  the exact tier catches them. The only near-duplicates are one stage at different difficulties
  (cosine 0.94–0.98, the same dense top-5 in 5 of 6 pairs). The semantic tier would make every
  difficulty share one context, a product change, to save at most 40 cold reranker calls per 6 h.
  So it ships off: one env var turns it on when a free-text reranked path exists.

**Found on the way:** Gemini `gemini-3.1-flash-lite-preview` answered in ~13 s on 2026-10-11, so
**every production rerank timed out at 5 s** and behavioural/system-design retrieval silently ran
in first-stage order. The first routed eval run measured nothing but timeouts and was re-run with a
30 s timeout for the eval process. The 5-minute degraded TTL is the cache's answer to this; the
provider latency itself is not fixed here (BACKLOG: provider timeouts).

**Verified:**
- 54 new ai-service tests (586 total), each run against the in-process store and Redis (fakeredis).
  They cover partitions, both tiers, invalidation (ingest, delete, live write-back, across two
  instances), degraded TTL, count/size/TTL bounds, an unreachable Redis with the breaker, the
  retried bump, and the semantic tier's restriction to reranked stages. Ten mutations of the
  cache's rules were each caught. Unit tests make no network call (BM25 stubbed).
- `scripts/verify_retrieval_cache.py`, 25/25 live:
  - exact hits despite case and spacing; other filter or top_k = miss;
  - a real ingest and delete each bump the generation, and the throwaway document is removed;
  - every key has a TTL;
  - Redis paused: retrieval answers in 0.45 s, the breaker skips Redis, and the cache recovers;
  - two interviews opened on Airbnb/hard: the second's retrievals are all exact hits, and one
    reranker call for both.
- Backend 477, API contract check green (no spec changes). Spend ~$0.021 of a $0.50 cap.

### D-074 — The focus-path weakness score stays below 1 (fixes D-070)

**What:** a topic's score is now `(failed + lapses + hinted + 1) / (submissions + lapses + hinted + 2)`.
D-070 divided by submissions alone, so lapses and hints could push it past 1: UI C's walkthrough
showed "Score 1.25" (2 failed submissions, 1 lapse, 1 hint), and the worst case grows without
bound.

**Why this formula, not a cap:** a lapse or a hint is an event as well as a struggle, so it
belongs in both counts. That keeps every score below 1, still raises it with each failure, lapse
and hint, and leaves scores with no lapses or hints exactly as before (1 of 1 → 0.67, 6 of 10 →
0.58, 0 of 3 → 0.2). A `min(1, …)` cap would have tied every heavy struggler at 1, losing the
ranking between them. The 0.4 weak threshold is unchanged; with lapses or hints a topic now scores
a little lower than under D-070, so slightly fewer borderline topics qualify.

**Verified:**
- A sweep test over submissions 0–6 with every failure count, and lapses and hints 0–4:
  0 < score < 1, and each signal raises it. The new tests fail on the old formula.
- The spec now declares `FocusTopic.score` as 0–1, so the route harness rejects anything above.
- Backend 477 tests, build, `verify_learning.py` 34/34 live. The walkthrough user's path rebuilt
  through the API: "array" went from 1.25 to 0.833, and no stored path has a score above 1. Paths
  built earlier keep their old numbers until rebuilt.

### D-073 — UI Group C shipped: every coding, learning, sharing and email feature has a screen

**What:** the web half of Group C, built by GPT from one handoff plus one follow-up (PR #25:
`b41df65`, `aca1a89`, `6f6f942`), verified independently before merge.
- **Coding engine (D-069):** 7-language picker (saved preference restored); custom test cases
  judged against the reference solution, with a malformed input's error shown inline on that box;
  failing cases explain the diff in words and label the expected value "Expected (reference
  solution)".
- **Learning (D-070):** Problem of the Day card and `/daily` history; `/review` (due and upcoming,
  remove) with a navbar badge; Submit shows the review-queue outcome; "Build my focus path";
  hint reveals are recorded.
- **Sharing and proctoring (D-071):** replay with step-through playback; share dialog that warns
  about résumé content before creating a link and shows the token once; revoke; a public page with
  no navbar that never sends the viewer's token. Assessments show the notice up front, batch events
  (flushed when the tab hides), send paste/copy as a character count only, and show a neutral
  integrity summary.
- **Email (D-072):** a verify banner with resend and a live cooldown from `retryAfterSeconds`.

**Verified (by Claude):**
- web 228 tests (211 at handoff, +17 in the follow-up), lint, build, contract check clean; the only `fetch(` is the client
  adapter.
- Live against the stack, every flow above. The public page's requests carried no Authorization
  header while signed in (checked by wrapping `fetch`); its HTML has robots noindex and
  no-referrer; no CANARY or viewer data rendered. A 21-character paste reached the database as
  `chars: 21` with no text.
- axe: 18 audits (9 pages × light/dark), 0 violations; no horizontal scroll at 320 px.
- The follow-up fixed three things the handoff's own audit missed: "1 reviews due", review-queue
  buttons with identical accessible names, and "1 seconds" / "1 characters".
- Method notes for this browser pane: it auto-cancels native `confirm`, doesn't hide the page on a
  tab switch, and doesn't fire clipboard events for Cmd+C/V, so those handlers were driven
  directly (GPT confirmed clipboard events in Chrome). `scrollWidth` includes the 6 px scrollbar;
  check `scrollX` for overflow.

**Found, fixed next:** the focus path's weakness score can exceed 1 ("Score 1.25"), because
D-070's numerator counts lapses and hints on top of failures but the denominator counts only
submissions. Backend-only; the UI shows whatever the API returns.


### D-072 — Verification and reset emails are actually sent (closes F-07)

**Why:** Group C, Phase 10. Sign-up and forgot-password created working links but only printed
them to the server log, so a real user who forgot their password had no way back in.

**Decided:**
- **A two-mode mailer** (`services/email.ts`), chosen by `EMAIL_PROVIDER`:
  - `log` (the default) prints the email, link included, as before. Local dev stays on it even
    with a key in `.env`.
  - `resend` sends through Resend's HTTP API with native fetch and a 10 s timeout.
    `RESEND_API_KEY` is required and must look like one (`re_…`), or the backend refuses to
    start, like `JWT_SECRET`: a deployment that silently fell back to logging would look
    healthy while nobody could reset a password.
  - An unknown provider is also a startup error, not a fallback.
  - `EMAIL_FROM` defaults to Resend's test sender.
- **Sending never decides an auth response.** Emails go through `deliverInBackground` and the
  response returns at once:
  - a provider outage doesn't fail sign-up;
  - forgot-password returns the same 200 in about the same time whether or not the account
    exists. Awaiting the send only for real accounts would have reopened the enumeration this
    endpoint was built to close, as a timing difference.

  Failures are logged with a masked address (`a***@gmail.com`). The key, full addresses and links
  (which are credentials) never reach the log in resend mode. Shutdown waits for in-flight sends.
- **`POST /auth/resend-verification`** (signed in): a new link replaces the old one; 409
  `already_verified`; 429 with `retryAfterSeconds` within a minute of the last email. A failed
  sign-up email can be re-sent.
- Emails are plain text plus a small inline-styled HTML version; the username is HTML-escaped.

**Verified:**
- **A real email arrived.** `scripts/verify_email.py --to <Resend account address>` switched the
  running backend to resend, signed up and asked for a reset. Resend accepted both (ids logged),
  with no failure and neither the key nor a link in the log. `backend/.env` was restored byte
  for byte, back in log mode.
  - Advait received both. The reset link opened the reset page; the confirm link verified the
    account, and `--confirm` saw `email_verified = true` in Postgres.
  - The confirmation email landed in Gmail's Spam: Resend's shared test sender has no reputation
    on our behalf (BACKLOG: a verified sending domain).
- Startup with `EMAIL_PROVIDER=resend` and no key: exit 1, "Refusing to start". Default mode
  live: the sign-up email is printed, and `[startup] email: log`.
- Tests: backend **475** (was 452).
  - The mailer against a fake Resend on a real socket: request shape and bearer key; a 403
    reason surfaced without the key; timeout; unreachable; masked logging; HTML escaping;
    config fail-closed.
  - The auth routes: the right link per flow; the same response for a known and an unknown
    address with nothing sent for the unknown one; a slow or failing provider never delays or
    changes a response; resend-verification's 409 and 429.
  - Mutation: awaiting the reset email inside forgot-password fails two of them.
- The key was created send-only, so it can't read delivery status from Resend (BACKLOG: a
  bounce webhook).

**Follow-up, found while writing the UI C handoff:** `GET /users/me` didn't say whether the
address was confirmed, so the web couldn't decide when to offer "resend confirmation".
`Account.email_verified` is now returned (additive; web types regenerated, web tests unchanged).


### D-071 — Interview replay, public share links that leak nothing, assessment proctoring

**Why:** Group C, Phase 9. A finished interview could only be seen by its owner, and a timed
assessment had a timer but no record of what happened during it. Exit criteria: public links
expose no private data (tested), and proctoring events are recorded. No model calls.

**Decided:**
- **One allowlist serializer** (`services/replay.ts`) for both the owner's replay
  (`GET /interviews/{id}/replay`) and a public link, so the owner previews exactly what a link
  shows.
  - It's built field by field because the data is hostile to sharing. A session and its messages
    carry the user id, résumé excerpts, the retrieved context (which can include résumé
    chunks), live-fetch URLs, the agent's rationale and model cost. Evaluations and the report
    are model output that "may carry extra keys".
  - What's shown:
    - company, persona, mode, and the date (no times: events carry offsets in seconds);
    - questions, follow-ups, answers and hints as text;
    - evaluations as score, raw score, hint penalty and the three feedback lists;
    - the report's score, known-stage scores and lists.
  - A pushback follow-up shows `pushback: true` but not the evidence it quoted, which comes from
    the retrieved context.
  - An unknown message kind is skipped: a future private field stays private until it's added
    on purpose.
  - A résumé-grounded interview's questions can mention the résumé. That's the content being
    shared; the create response returns `resumeGrounded` so the client can say so first.
- **Links** (`POST`/`GET /interviews/{id}/share`, `DELETE …/share/{linkId}`, public
  `GET /public/interviews/{token}`).
  - The token is 32 random bytes, base64url. Only its SHA-256 is stored, plus a 4-character hint;
    the token is shown once.
  - Links work only for a completed interview with a **stored** report. The public page reads,
    never generates, so a link can't spend model calls (409 `report_not_ready` otherwise).
  - At most 5 active links per interview. Optional expiry (1–365 days) and an optional display
    name chosen by the owner; nothing is taken from the account.
  - The public route never reads `req.user`. A revoked, expired, unknown or malformed token gets
    the same 404 body.
  - Opening a link is one `UPDATE … RETURNING`, so a just-revoked link can't be served by a read
    racing the revocation, and views are counted.
  - Headers: `Cache-Control: no-store` (a revoked link must die in caches too),
    `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer` (the URL is the
    credential).
- **Proctoring** (`POST /assessments/{id}/events`).
  - The browser batches events: tab hidden/visible, window blur/focus, paste/copy,
    fullscreen exit/enter. Each is exactly `type`, `at` and, for paste or copy, `chars`.
    Any other field is a 400, so pasted text can't be stored even by a client that sends it.
  - Only the owner, only while the assessment is active (409 `assessment_closed`), timestamps
    within a minute of the assessment's window, 1–50 per batch, 2000 per assessment (409
    `event_limit`).
  - `integrity` is on the assessment and on its submit result: tab switches, seconds hidden (an
    unclosed hide counts to the finish or deadline), blurs, pastes and characters, largest
    paste, copies, fullscreen exits.
  - Flags at 3+ tab switches, 60+ seconds away, or a single paste of 200+ characters. They're
    indicators for a reviewer and never change the score: a notification blurs a window, and
    pasting your own snippet is fine.

**Verified:**
- **CANARY test** (`sharing.routes.test.ts`). Every private field of a seeded session carries
  "CANARY": résumé excerpt, context, grounding, confidence reason, live-fetch URL, agent
  rationale, challenge claim and evidence, evaluation and report extra keys, a non-stage report
  key, an unknown message kind.
  - Neither the owner's replay nor the public page contains it, nor any id, the cost, or a time
    of day.
  - Two careless widenings of the allowlist each fail it: spreading the evaluation, and
    appending `groundedIn` to a question.
- `scripts/verify_sharing.py` (new), **27/27** live. The shared interviews are written into
  Postgres with the same canaries, so no model calls:
  - the replay and the public page canary-free; the page equals the owner's preview plus the
    chosen name, with the right headers, the same for a signed-in viewer, and views counted;
  - the ai-service's call counter didn't move;
  - only the SHA-256 stored;
  - 409s for no report and a sixth link; another user can't list or revoke;
  - revoked, expired, unknown and malformed all the same 404;
  - proctoring: summary and flags, pasted text refused and not stored, another user 404, the
    summary on the assessment and the submit result, 409 after submit;
  - 0 `openapi_violation`.
- Tests: backend **452** (was 411): canary, links, public page, proctoring routes, the integrity
  summary. Web 135, lint and tsc on the regenerated types.

**Found (BACKLOG):** sharing an assessment the same way; a retention window for raw proctoring
events.

### D-070 — Learning features: Problem of the Day, an SM-2 review queue, personal paths from weak topics

**Why:** Group C, Phase 8. Practice had no daily hook and no memory of what a user struggled
with, and the recommendations endpoint picks with `random()`, so nothing a user follows over days
stays put. Exit criteria: deterministic selection, route tests, live checks. No model calls.

**Decided:**
- **Problem of the Day** (`GET /problems/daily[?date=]`, `/problems/daily/history?days=`).
  - The pick is a pure function of the date (`services/daily.ts`). The weekday sets the
    difficulty: Mon–Tue easy, Wed–Fri medium, the weekend hard. Each difficulty walks a seeded
    shuffle (FNV-1a seed, mulberry32) of its slug-sorted pool, one problem per day of that
    difficulty, so nothing repeats until the pool is used up.
  - A new cycle never starts with the problem the last one ended on. That happens about once in
    43–64 boundaries, so a two-year test never hit it; the test scans a century of days, and
    fails with the guard removed.
  - Each day is recorded in `daily_problems` the first time anyone asks, and is never
    recomputed. Growing the catalogue reshuffles future days but can't rewrite history.
    Concurrent first requests insert with `ON CONFLICT DO NOTHING` and read back.
  - Days are UTC. Signed in, the response adds `solvedOnDay`, `solved` and a daily streak, which
    counts days the user solved *that day's* problem *on that day*. `current` still counts from
    yesterday while today is unsolved.
- **SM-2 review queue** (`GET /review`, `POST`/`DELETE /review/{problemId}`).
  - `sm2.ts` is textbook SM-2: the ease factor is updated first and sets the interval;
    intervals go 1, 6, then round(previous × EF); EF has a floor of 1.3. It's pure, tested
    against hand-computed sequences.
  - Grades come from Submit, never Run, inside the submission's own transaction (submission,
    path progress and review land together):
    - a failure is quality 1 (a lapse, due tomorrow) and enrols the problem;
    - a pass enrols a problem only if the user struggled with it (failed attempts or hints
      shown), graded `passQuality` = 5 − min(failures, 2) − (hints ? 1 : 0), never below 3. A
      clean first pass never enters the queue;
    - a pass on a queued problem is graded only once it's due. Solving early is practice and
      leaves the schedule alone, as SM-2 intends. A failure is a lapse whenever it happens.
  - Hints are revealed in the browser, so `POST /problems/{id}/hints/viewed {count}` records the
    count. It never decreases; anything more than the problem's hint count is a 400.
  - Migration 017 backfills every past failure into its user's queue, due today (25 rows locally).
- **Personal path from weak topics** (`POST /learning-paths/generate`).
  - Per topic, a Laplace-smoothed struggle rate: (failed + later lapses + hinted problems + 1) /
    (submissions + 2), weak at 0.4 and up with 2+ submissions; the 3 weakest are the focus.
  - Problems are the unsolved ones in those topics, easiest first, preferring ones that cover
    several focus topics, alternated across topics, at most 10. The weights are in
    `services/weakness.ts`.
  - Deterministic: the same history gives the same path, whatever order rows arrive in.
  - It reuses `learning_paths` with an `owner_user_id`, so progress tracking works unchanged. One
    per user; regenerating replaces it in one transaction.
  - Private: another user or an anonymous caller gets a 404 (read or complete). It's never in
    their list. `markCompletedInEveryPath` now writes progress only on curated paths and the
    caller's own. The slug is `focus-` plus a hash, never the user id.
  - Responses carry each focus topic's numbers and each problem's `focusTopic`.
  - Without enough to go on it's a 409 with a `code`: `not_enough_history` (fewer than 3
    submissions), `no_weak_topics`, `nothing_left_to_practise`.
- `SubmitResult.review` reports what the submit did to the queue (`enrolled`, `reviewed`,
  `lapsed` or `unchanged`, plus the grade and the due date), so UI C can say "added to your
  reviews, due tomorrow".
- `isPersonal` is always sent but isn't `required` in the spec: making it required broke a
  typed fixture in a web test, and Claude doesn't edit `web/`. UI C can tighten it.

**Verified:**
- `scripts/verify_learning.py` (new), **34/34** live:
  - today's problem stable and of the weekday's difficulty, recorded; a future date is a 400;
  - 6 concurrent first requests for an unrecorded day agree, with exactly one row;
  - 60 days of history with no repeats;
  - solving today's problem gives a streak of 1, for that user only;
  - the review queue end to end, with due dates moved back in Postgres to stand in for waiting:
    enrol on failure, nothing on a clean pass, unchanged when early, then intervals **1 → 6 →
    14** (= round(6 × 2.26)), a lapse back to 1, hint-then-pass graded 4, manual add/remove;
  - the personal path: 409 without history; built from the user's failures (stack, string);
    every problem unsolved and on-topic; identical when rebuilt; one per user;
  - privacy: 404 for another user and for anonymous, not in their list, and no progress row on
    anyone else's path; solving a path problem counts on it;
  - 0 `openapi_violation`.
- Mutation:
  - visibility check removed → the privacy test fails;
  - cycle-boundary guard removed → the century test fails;
  - the transaction-order tests pin submission and review writes between BEGIN and COMMIT.
- `verify_coding_engine` 20/20 and `verify_phase7` 46/46 after the submit path became
  transactional.
- Tests: backend **411** (was 330): SM-2 sequences, a full year of daily picks, the planner, and
  route tests for every endpoint including privacy and transactions. Web 135, lint and tsc on the
  regenerated types; code-runner 424; ai-service untouched.

**Found (BACKLOG):** topic names are inconsistent (`BFS` vs `breadth-first-search`), so the
weakness score splits one topic in two; and SM-2's self-grading isn't offered yet.

## 2026-10-10

### D-069 — Coding engine: custom test cases, failing-case diffs, JavaScript/Go/Rust; runs 2 s faster

**Why:** Group C, Phase 7. The judge ran only the four examples and the hidden suite, reported a
wrong answer as two JSON lines to compare by eye, and supported four languages. Exit criteria:
custom test cases and a failing-case diff; JavaScript, Go and Rust hardened exactly like the
existing four; verified across all 150 problems the D-042 way; runs still through the D-063 queue.

**Decided:**
- **Custom test cases are judged against the reference solution.** `customInputs` (Run only, up to
  10, each ≤ 10,000 characters, the examples' format) get their expected output from the
  problem's Python reference (`backend/reference_solutions/<slug>/solution.py`, now shipped in
  the prod image). A user doesn't have to know the answer, as on LeetCode.
  - Before anything is queued, `POST /validate` on code-runner checks each input against the
    signature (types, names, int32 range, one-character chars, level-order trees; LCA's `p`/`q`
    must be in the tree, the cycle's `pos` an index). A bad input is a 400 with
    `customInputErrors: [{ index, error }]` and costs no sandbox. All 7,500 existing inputs pass
    the validator (tested), so pasting an example never gets rejected.
  - An input the reference itself can't run (e.g. `top` on an empty stack) comes back
    `judged: false` with `inputError`, alongside what the user's code did.
  - Custom cases never touch the hidden suite: they ride with the four examples and come back
    in their own `customResults`. Submit refuses them.
  - **One sandbox per job at a time.** The reference runs first, then the user's code, in the same
    queued job. So the queue's cap is still the cap on live containers. Running them in
    parallel would double the containers per job, and the load test catches that (below).
  - Problem-specific constraints ("exactly one answer") aren't validated. For an input with
    several valid answers, the order-independent comparison applies as it does to the real
    cases; beyond that the reference's answer is the one judged.
- **Diffs** (`code-runner/src/diff.ts`): every failing case gets a `diff`, with the same rules as
  `compareOutputs`, so a diff exists exactly when the case failed (tested over the edge cases):
  - `value` at a `path` (the first differing element; for strings also `charIndex`);
  - `length` (every shared element matched, but the arrays differ in length);
  - `type`;
  - `format` (the output isn't JSON);
  - for order-independent answers, `items`: what's missing and what's unexpected, as multisets,
    at most 10 each.

  A design problem's `path[0]` is the operation index. A diff is part of its case's result, so
  `clientSubmitResults` (D-057) passes it exactly where the case is visible: examples, custom
  cases and the first failing hidden case. Every other hidden case is still exactly
  `{ passed, hidden: true }` (tested at the route and live).
- **JavaScript, Go, Rust**, following LeetCode's conventions: JS functions and classes; Go funcs
  with `Constructor` and exported methods; Rust `impl Solution` with snake_case names,
  `Option<Box<ListNode>>` and `Option<Rc<RefCell<TreeNode>>>`.
  - The user's code keeps the editor's line numbers in compiler errors. It comes first in JS and
    Rust. Go gets its own `solution.go`, with an `ifimports` tool in the image that adds missing
    standard-library imports on line 1 without reformatting (goimports would shift every line).
  - Rust's harness lives in its own module, so its `use`s can't clash with the user's.
  - Rust's linked-list-cycle uses `Rc<RefCell<ListNode>>`: a Box list can't have a cycle, which
    is why LeetCode offers no Rust for it.
  - Go ships no prebuilt standard library; the image warms a build cache, without which every run
    recompiles `fmt` and `encoding/json` on one CPU.
  - The starter code follows mechanically from each problem's signature:
    `scripts/problemgen/language_templates.py` writes it for all 150 (`--check` for drift), and
    `common.py` emits it for future problems. All 108 generator-owned entries still reproduce
    byte for byte.
- **Hardening is the same config, not a copy of it.** `sandboxConfigFor(lang)` uses one
  `buildContainerConfig`, and a test compares every language's config with Python's (minus image
  and command). Another asserts each Dockerfile's last `USER` is `runner`.

**Found and fixed:**
- **Every Run took ~2 s, whatever the code** (pre-existing, D-033). The memory sampler's
  non-streaming `docker stats` call waits for a second reading to compute CPU deltas, and the
  run waited for the in-flight call after the program had exited. Samples are now `one-shot`,
  and the wait after exit is capped at 150 ms.
  - Wall time for two-sum, 50 cases: JavaScript 2.0 → 0.14 s, Python 2.0 → 0.18 s, Go 0.27 s,
    Rust 0.65 s, Java 0.7 s, C++ 0.95 s.
  - `memoryKb`, previously missing for short runs, is now reported. For compiled languages it
    includes the compiler's peak (C++ ~230 MB), which was always so and is now visible (BACKLOG).
- **The production code-runner image couldn't run Python** (pre-existing). `Dockerfile.prod`
  copied only `dist/`, and the harness files are plain files tsc doesn't copy, so every Python
  run in a prod build failed with "Harness file not found". JavaScript would have too. The smoke
  test only checked `/health`. It now generates every language's harness inside the image (and
  failed on the old one before the fix), and checks the backend image carries all 150
  reference solutions.
- **The Rust harness had no list reader or writer.** `verify_problems.py` caught it on its first
  run (8 problems). A unit test now checks that every converter the generated Rust calls is
  defined; it fails for exactly those 8 when the helpers are removed.

**Verified:**
- `verify_problems.py`: **1,050/1,050 cells** (150 problems × 7 languages), against the
  independent oracles, on freshly restarted services.
- **Mutation:** a plausible bug planted in each new language's reference for 15 problems, one per
  harness path (in-place voids, lists, trees, node references, cycle, design with constructor,
  double, string grid, order-independent outputs). All 45 caught, every failing case judged on
  real output with a diff. Where the planted bug is the same, it fails the same number of cases
  in all three languages.
  - Low margins worth knowing: lru-cache's missed recency refresh fails only 5 of 50 cases, and
    number-of-islands without the "up" direction fails 2 of 50 (BACKLOG).
- **Adversarial, per new language, through the real runner:**
  - writing `/etc/passwd`: blocked;
  - a TCP connect to 1.1.1.1: unreachable;
  - 200 forked processes: capped at 121–127 (`PidsLimit` 128, runtime threads included);
  - an infinite loop: TLE at 15 s, no containers left.

  Control: the same images without the flags allowed 203 processes, a root write and the network.
- **Queue:** `load_test_run_queue.py --custom` (20 simultaneous Runs, each with 3 custom
  inputs): peak 4 live sandboxes at cap 4, 20/20 correct. With the runner mutated to hold a second
  sandbox for the whole job: peak 8, FAIL.
  - Method note: the dev code-runner's file watcher had silently stopped reloading, so the first
    two mutation runs tested unmutated code and "passed". Live checks now restart it explicitly.
- `verify_coding_engine.py` (new) 20/20:
  - starter code in all 7 languages for all 150 problems;
  - Run and Submit in 7 languages on list, tree, design and in-place problems;
  - custom inputs: judged, malformed, unjudged and limits;
  - diffs, and hidden-case redaction;
  - 0 `openapi_violation`.

  A Run with 3 custom inputs costs ~0.17 s more (the reference's sandbox). `verify_phase7` 46/46.
- Tests:
  - code-runner 424 (was 48): diff, validator over every existing input, generators for all 150
    signatures, per-language config, and the custom-case orchestration with an injected executor
    (sequencing, input filtering, judging; each mutation-checked);
  - backend 330 (was 309);
  - web 135, lint and tsc on the regenerated types; ai-service untouched;
  - prod images: smoke test passes; CI builds all 7 sandboxes.

## 2026-10-09

### D-068 — UI Group B shipped: the interview page streams, and exposes personas, hints, pushback and adaptive mode

**What:** the web half of Group B, built by GPT/Codex from one handoff plus one follow-up (PR #19:
`4a46751`, `e85af73`), verified independently before merge.
- **Streaming:** the page starts and answers through the SSE endpoints (D-065). It uses a tested
  reader (`web/src/lib/sse.ts`) and typed `api` stream methods (openapi-fetch `parseAs: "stream"`).
  - The question appears as it's generated, and `done` replaces it with the authoritative text.
  - The evaluation shows as soon as its event arrives.
  - A retryable error keeps the answer and offers Retry; a 409 reloads the session; leaving
    aborts the request.
- **Personas, modes, hints, pushback (D-066, D-067):**
  - tone and mode pickers on the start screen, shown in the session header;
  - a hint button with a live countdown, inline "Hint n/3", and the penalty with the raw score on
    the next evaluation;
  - a pushback callout quoting claim vs evidence;
  - `pivot` handled, with a "Why this question?" disclosure of the agent's rationale.
- `metadata_json` / `report_json` are narrowed on `kind`; the `never` workarounds from D-064 are
  gone. `page.tsx` went from 733 to 447 lines, split into `web/src/components/interview/`.

**Verified (by Claude):**
- web 135 tests (was 96), lint, tsc, build; contract check clean; the only `fetch(` is the
  client adapter.
- Live against the stack:
  - the opening question streamed in 4 chunks and was then replaced;
  - Friendly + Adaptive shown;
  - hint locked → unlocked at 30 s → shown → re-locked, with the penalty on the next grade;
  - an Adaptive probe and then a pivot within one stage, each with its rationale;
  - pushback rendered with the challenge flag enabled temporarily (`backend/.env` restored);
  - leaving mid-answer logged `stream_client_gone` and stored nothing;
  - no console errors.
- axe: one serious violation the handoff's own audit missed. The conversation scroll region wasn't
  keyboard-focusable, which only shows once the transcript overflows. The region existed on `main`
  too; fixed in the follow-up. After it: 0 violations in light and dark with a scrolling
  transcript, Tab reaches it with a visible focus ring, and arrow keys scroll it. 320 px and
  reduced motion pass.
- Method note: an axe colour-contrast "failure" (1.04:1) right after switching theme was the
  buttons' CSS colour transition, not a defect. Wait for transitions before scanning.

**Process notes:**
- GPT commits locally and doesn't push; Claude pushed the branch after verifying.
- From now on GPT's commits end with `Co-Authored-By: GPT <model name> <noreply@openai.com>`
  (Advait). The two UI B commits predate that.

**Found, not fixed (BACKLOG):** only 4 of 10 companies selectable; no way to reopen an
in-progress interview after leaving the page; no per-call model timeout (one grading call took
42 s); an aborted grading call's spend isn't charged to the interview.

### D-067 — Agentic interviewer behind a mode switch; every interview's model cost recorded and capped

**Why:** Phase 6, the last backend phase of Group B. The interview was a fixed loop: behavioral,
coding, system design, core CS, with at most one follow-up each. The roadmap asked for an agent that
decides to probe, pivot or move on, with cost per interview measured and capped, and the old flow
kept behind a flag. Spend cap $1; the phase spent about **$0.27**, most of it the gpt-4o test
candidate and judge.

**Decided:**
- **A JSON-step ReAct loop, not native tool calling.** Gemini now requires a `thought_signature`
  on function-call turns, and the pinned langchain-google-genai 2.0.0 drops it, so returning a tool
  result fails with a 400 (found in a two-call smoke test before building anything). Each step is
  one JSON object, either `search_context(query)` or `decide`. The loop runs the search and feeds
  the result back as text.
  - It's at most 3 steps and 2 searches, and the same on every provider. It goes through
    `invoke_with_fallback` like every other chain.
  - Searches are local and dense-only: no reranker call, no live fetch.
  - A pivot the agent didn't research is grounded automatically on its own focus.
- **The backend owns the rules; the agent proposes.** `POST /api/interview/agent/turn` is told the
  moves allowed right now and returns one of them or `fallback`. The backend checks it again.
  - At most 3 questions per stage. `finish` only on the last stage, `advance` everywhere else.
  - No second probe in a stage unless the last one raised the score. The prompt said so and the
    agent ignored it in simulation, so it's a rule now.
  - A rejected proposal, a failed call or `fallback` hands that turn to the fixed rule. The turn
    never fails because of the agent.
- **Moves:**
  - probe → a `followup`;
  - pivot → a new `question` in the same stage, stored with the context the agent searched, so
    hints and the challenge check stay grounded. The outcome's `action` is `pivot`;
  - advance → the usual next-stage question;
  - finish → `completed`.

  Agent-mode outcomes and question metadata carry an `agent` note: decided, rationale, steps,
  searches. A verified challenge (D-066) still takes precedence.
- **Mode:** `mode` on both start endpoints, stored on the session (migration 016). The default is
  `INTERVIEW_MODE`, which stays `fixed` until UI B shows agent moves. Fixed mode's code path and
  behaviour are unchanged; every pre-existing test passes untouched.
- **Cost per interview, for both modes:**
  - The ai-service meters every model call per request and reports it in an `x-llm-usage` header.
    A stream's header leaves before generation runs, so streams report in their `done` or `error`
    event instead.
  - The backend sums usage per operation (AsyncLocalStorage) and adds it to
    `interview_sessions.llm_calls` / `llm_cost_usd`. That covers start, turns, hints and the
    report, even when the operation fails: the calls were made.
  - Recording never fails an operation.
- **Cap:** `INTERVIEW_COST_CAP_USD` (default 0.02, about 4× a typical agent interview). Once an
  interview's recorded spend, plus spend earlier in the same turn, reaches it, the agent is no longer
  consulted, and the interview continues on the fixed rules.

**Measured** (`python -m app.eval.simulate_interviews`, recorded and replayed by pytest): 5 full
interviews through the real backend.
- **Candidates:** simulated in three styles, strong (gpt-4o), weak (vague but not wrong) and
  confidently wrong (both gpt-4o-mini). The interviewer runs on Gemini.
- **Judging:** each agent decision is judged by gpt-4o, which sees what the agent saw. The rule
  checks read the stored transcript, not the API's claims.

| | Result | Bar |
|---|---|---|
| Rule breaks (order, ≤3 per stage, finish only last) | **none** in 5 interviews | 0 |
| Agent decisions judged sensible | **91%** of 23 | ≥ 80% |
| Agent probes the weak candidate more than the strong | weak **75%** vs strong **71%** (wrong-facts 50%) | weak > strong |
| Cost per interview | agent **$0.0049** (23 calls, 11.3 answers) vs fixed **$0.0033** (16 calls, 8 answers) | measured |
| Agent failures needing fallback | 1 (a blocked second probe) | — |

**What the numbers don't hide:**
- The adaptivity margin is thin. The agent still fills the third question in nearly every stage.
  When the new rule blocks a repeat probe, it pivots instead, and the judge's two "not sensible"
  verdicts are exactly those pivots (it wanted a probe). So agent mode costs ~50% more per interview
  for modest adaptivity.
- In the first simulation the agent probed 87.5% of the time for every candidate. Two things
  changed for the second run:
  1. A gpt-4o-mini "strong" candidate averaged about 6/10 with the strict grader, so it wasn't a
     strong candidate; the strong candidate became gpt-4o.
  2. The no-stalled-probe rule was added.

  A prompt asking for "advance by default" changed nothing on recorded turns. With an outright
  excellent answer (9/10) the agent does advance.
- The obvious next step is a whole-interview question budget the agent must spend where it learns
  most, the way a real 45-minute interview forces it to (BACKLOG).

**Verified:**
- ai-service 532 (+24), including the agent loop on a fake model (bounded loop, forced decision,
  every malformed or disallowed move a fallback, capped searches, automatic pivot grounding) and
  per-request usage. Backend 308 (+22), including moves, guardrails, fallback, cap and usage
  charging (also on failed turns). The allowed-move re-check and the cap each fail their tests when
  removed. Web 96, lint and tsc on the regenerated types; code-runner 48; drift check clean.
- Live:
  - `scripts/verify_agent.py` 20/20: an agent-mode interview, 23 calls / $0.0041 recorded, agent
    notes stored.
  - `--cap` with a temporary $0.001 cap, 20/20: consulted for 2 turns, capped from turn 3, never
    consulted again, and the interview completed. `backend/.env` was restored byte-identical.
  - `verify_phase7` 46/46, `verify_resume_isolation` 43/43, `verify_streaming` 22/22,
    `verify_interviewer` 14/14, 0 `openapi_violation`.

## 2026-10-08

### D-066 — Interviewer upgrades: personas, a hint ladder with a score penalty, grounded challenge; previous_answer stays off

**Why:** Phase 5 (Group B). Each upgrade had to be measured, not just built, with no retrieval
regression. Advait's spend cap was $1; the phase spent about **$0.21**.

**Decided:**
- **Personas** (`neutral` default, `friendly`, `terse`, `adversarial`). Chosen at the start of an
  interview (`persona` on both start endpoints) and stored on the session (migration 015). Used
  for questions, follow-ups, hints and challenges; **never** for retrieval, grading or the report.
  The persona is a variable at the *start* of the one system message.
  - Neutral renders the old prompts byte for byte, pinned by hash, so every earlier measurement
    still holds.
  - At the end of the message, the model ignored it.
  - A second system message is rejected by Gemini's client but accepted by OpenAI and by the
    fake test model. The first live run caught this; no unit test could.
- **Hint ladder:** `POST /interviews/{id}/hint`, at most 3 hints per question.
  - The rungs are: what to notice; the mechanism, unnamed; then named, with steps.
  - Each rung unlocks after `HINT_UNLOCK_SECONDS` (30) stuck on the question or since the
    previous hint, and costs 1 point off that answer's score (never below 1). The answer's
    evaluation keeps `rawScore`, `hintsUsed` and `hintPenalty`.
  - A hint is generated outside the transaction (D-057) and recorded under a row lock only if
    the turn and the hint count are unchanged.
  - The answer's commit recounts hints under the same lock, so a hint given while an answer is
    graded is never missed: one of the two gets a 409.
- **Grounded challenge:** when the stage's follow-up is unused, a check runs alongside the
  evaluation, adding no latency. It decides whether the answer states something the retrieved
  context directly contradicts. Pushback needs **three** things:
  1. the model says so;
  2. both quotes are found verbatim (ignoring case, whitespace and curly quotes, at least 12
     characters);
  3. a second, narrow look at just the two quotes confirms the context says the claim is false.

  A verified contradiction becomes the stage's follow-up, carrying `challenge: {claim, evidence}`.
  Any failure falls back to the normal flow. It sits behind `INTERVIEW_CHALLENGE_ENABLED`
  (default off) until UI B shows it.
- **`previous_answer` stays off, measured** (`app.eval.run --previous-answer`):

  | Variant | nDCG@5 | MRR | hit rate |
  |---|---|---|---|
  | baseline (not sent) | **0.909** | 0.917 | 0.952 |
  | + a strong previous-stage answer | 0.411 | 0.407 | 0.452 |
  | + a mediocre previous-stage answer | 0.627 | 0.607 | 0.714 |

  The previous answer is about another stage's topic and drowns the query. That's far outside
  the ±0.024 noise band. The baseline still matches the shipped 0.9009, so nothing in this phase
  touched retrieval.

**Measured** (`python -m app.eval.interviewer`; generations on Gemini flash-lite only, judged by
gpt-4o; recorded in `app/eval/fixtures/interviewer.json` and replayed by pytest):

| Part | Result | Bar |
|---|---|---|
| Personas: blind judge names the style | **75%**, held-out pairs 75% | ≥ 75% |
| Personas: question quality vs neutral | no drop (all ≥ neutral's 92%) | drop ≤ 12.5% |
| Hints: rungs in order (pairwise, both orders) | **88%** (3-way ranking 100%), held-out 2/2 | ≥ 80% |
| Hints: rung 1–2 gives the answer away | **0 of 16** | 0 |
| Challenge: pushback on correct answers | **0 of 10** (stable over 3 runs) | 0 |
| Challenge: contradictions caught | **5 of 7** (71%) | ≥ 50% |

- **Terse** is never named by a blind judge (0/12, with both judges). It is a third the length of
  neutral (21 vs 68 words) and is judged terser than neutral **12/12 side by side**: a short,
  plain question reads as "neutral" on its own. Friendly and adversarial are 12/12 blind.
- The two missed contradictions ("you can't use WebSockets", "no need to pre-warm") contradict
  contexts that list options rather than state requirements. The cautious verifier is the right
  side to err on. Without it, the first run pushed back on 1 of 7 correct answers (a different
  approach read as a contradiction).
- Hint rungs took three definitions:
  1. Naming the technique at rung 2 gave the answer away 3 of 6 times. For many questions the
     name *is* the answer.
  2. Not naming it made rung 2 vaguer than rung 1.
  3. "More specific than rung 1, describe the mechanism unnamed, and stop short of the step
     that completes the answer" passed.

**How the measurement had to change, and why:**
- **Gemini's free tier is 15 requests/minute *and* 500/day per model** (from Gemini's own 429s).
  The daily cap was hit mid-run and calls silently fell back to gpt-4o-mini. Two models were
  measured as one, so that run was discarded.
  - The eval now pins providers and paces itself.
  - Calls have a 60 s timeout and 3 attempts: one run stalled 15 minutes on a hung call, and
    another died on a DNS blip.
- **gpt-4o-mini was not a reliable judge for hint order.** Its reasons described hints it then
  ranked the other way, and its pairwise answers flipped with presentation order. Advait approved
  **gpt-4o as the judge only**. Pairwise comparison in both orders replaced the single 3-way
  ranking, which is still reported. For personas, gpt-4o and gpt-4o-mini agreed exactly.
- Held-out cases (4 company/stage pairs, 2 hint questions) were added before the final runs and
  never used for tuning. They score the same as the rest.

**Found:** retrieval for thin companies (Uber, Microsoft) returns other companies' documents, and
contexts often hold the same chunk twice. That's not this phase's concern; noted for later.

**Verified:**
- ai-service 508 (+59), backend 286 (+22, with `REDIS_TEST_URL`); web 96, lint and tsc on the
  regenerated types; code-runner 48. Contract drift check clean.
- The race guards each fail their test when removed. Neutral prompts match their pre-phase hashes.
  Every interviewer prompt has exactly one, leading, system message for every persona.
- Live, `scripts/verify_interviewer.py` 14/14:
  - persona stored and returned on the JSON, stream, GET and list paths;
  - hint locked → unlocked after 30 s → locked → rung 2;
  - both hints in the transcript;
  - the next answer's score carries the 2-point penalty, stored with the raw score;
  - a fresh ladder on the next question.

  With the flag on (`--challenge`, 16/16), a wrong answer about Amazon's Leadership Principles got
  pushback quoting the answer and the retrieved guide verbatim. `backend/.env` was restored after.
- `verify_phase7.py` 46/46, `verify_resume_isolation.py` 42/42, `verify_streaming.py` 22/22, 0
  `openapi_violation`.

## 2026-10-07

### D-065 — Interview questions stream over SSE, ai-service → Express → client; message metadata and the report get real schemas

**Why:** Phase 4 (Group B). An interview turn was one opaque request: the candidate waited for
evaluation, retrieval and generation to finish before seeing a word. Streaming has to cross two
hops and still keep D-057's guarantee that a turn is recorded whole or not at all.

**Decided:**
- **ai-service:** `POST /api/interview/next-question/stream` and `/generate-followup/stream`.
  They share their preparation with the JSON endpoints (`_prepare_next_question`,
  `_followup_payload`), so the two can't drift. Retrieval, bad input and a provider failing
  before its first token are still ordinary HTTP errors: the first partial is awaited *before*
  the response starts, so provider fallback works exactly as on the JSON path. After that,
  `delta` events carry the `question` field as LangChain's JSON parser grows it, and one `done`
  (the JSON endpoint's exact body, schema-validated) or `error` ends the stream. A partial that
  would rewrite text already sent is skipped; `done` is authoritative.
  `astream_with_fallback` only switches provider before anything was yielded, because splicing
  two models' text would be worse than failing.
- **Express:** `POST /api/interviews/stream` and `POST /api/interviews/{id}/answer/stream`.
  Input, unknown session and inactive session are JSON 4xx before the stream opens
  (`loadTurn`). Then: `evaluation` (answers only), `question` (kind + stage), `delta`s, and
  `done` (the JSON endpoint's body) or `error` (`{status, error, retryable}`, the same status
  the JSON endpoint would have used; 409 is `retryable: false`). The JSON endpoints are
  unchanged, so this is additive until UI B switches over.
- **The turn is recorded only once the whole question exists.** `answerTurn` and
  `startInterview` take an optional `TurnStream`. The streamed and JSON paths differ only in
  which ai-service call generates the question, and they commit in the same transaction.
- **Disconnect:** the client closing the connection aborts an `AbortSignal` passed to every
  ai-service call. The upstream fetch closes, Starlette cancels the generator, and the
  cancellation reaches the provider's stream, so generation stops. Nothing is written, and the
  same answer can be sent again. If generation had already finished, the turn still commits:
  it's paid for, and the user sees it on reload. A non-streamed evaluation in flight still runs
  to completion at the ai-service (FastAPI doesn't cancel plain handlers).
- **Backpressure is pull-based end to end.** Express awaits `drain` before reading the next
  upstream event. The upstream reader is pull-based (`sse-reader.ts`), and uvicorn's `send`
  blocks while its socket is full. So a client that stops reading stops the model instead of
  growing a buffer.
- **Proxies:** `X-Accel-Buffering: no` on both hops, and a `: keepalive` comment every 15 s on
  the Express stream (an evaluation has taken 112 s before, D-061), so Nginx's default 60 s read
  timeout doesn't cut it.
- **Cancelled model calls** count as `cancelled` in `/metrics/llm`, not as failures, and their
  tokens still count toward cost. The ai-service drops INFO logs, so the log line alone was
  invisible.
- **Contract:** both stream endpoints are in `openapi.yaml`, with one schema per event's
  `data`. The validator checks `text/event-stream` responses event by event: the route-test
  harness parses every stream it receives, and `OPENAPI_VALIDATE_RESPONSES` checks each event
  as it's sent. FastAPI documents the event unions via an `EventStreamResponse` response class.
  `main.py` drops the `"type": "string"` FastAPI adds beside the `$ref`.
- **`metadata_json` and `report_json` have real schemas** (closes D-064's open item):
  `InterviewMessageMetadata` is a `oneOf` over `kind` (question, followup, answer, evaluation),
  and `report_json` is `StoredInterviewReport`. `InterviewReport` is now that plus `sessionId`
  and `company`, and `InterviewStart` and `ResumeEvidence` are named. One route-test fixture
  stored `{ kind: "question" }` alone, which no real row looks like. It's now complete; no
  assertion changed.
- **Generated web types:** `web/src/lib/api/schema.d.ts` is regenerated in this backend commit
  (Advait approved). It's generated output, never hand-edited, and the D-062 drift check would
  otherwise fail until UI B. Web tests, lint and `tsc` pass on it unchanged.

**Measured** (`scripts/verify_streaming.py --measure 6`: interleaved pairs, same request, at
the ai-service, medians):

| | JSON endpoint | Stream: first text | Stream: done |
|---|---|---|---|
| `next-question` | 2,167 ms | **1,316 ms** (−39%) | 2,099 ms |

Gemini flash-lite writes a question in only ~4 chunks within ~0.5–1 s, so most of a turn's
wait is retrieval and time to first token. Streaming shows the question ~40% sooner; it
doesn't make the turn shorter. Outliers on both sides were provider 429 retries (free tier,
15 requests/min).

**Verified:**
- Tests: ai-service 449 (+14), backend 264 (+23, with `REDIS_TEST_URL`), web 96 and
  code-runner 48 unchanged. `tsc`, build, the drift check.
- Both guards fail when broken: the disconnect test times out if the close handler doesn't
  abort, and the slow-reader test fails if `send` stops waiting for `drain` (12.8 MB would be
  buffered). The ai-service disconnect and backpressure tests drive the real ASGI stack,
  middleware included.
- Live (`scripts/verify_streaming.py`, 22/22): both hops stream; `done` matches the JSON body
  and the stored transcript. Leaving mid-question at the ai-service bumps `cancelled`; leaving
  through Express aborts upstream (`"outcome":"aborted"`), records nothing, and the model was
  still generating; resending works. Two simultaneous answers give one `done` and one 409
  `error`. A client paused for 3 s still gets a complete stream. Input errors are JSON 400/404.
- `verify_phase7.py` 46/46 and `verify_resume_isolation.py` 41/41 on the branch, 0
  `openapi_violation` across all live runs since the restart. All 28 stored sessions (166
  messages, 3 reports) in the local DB validate against the new schemas. A single mutated
  evaluation score is rejected.

## 2026-10-06

### D-064 — UI Group A shipped: homepage paint, accessibility, microphone states, generated client (closes F-09)

**What:** the web half of Group A, built by GPT/Codex from one handoff (PR #15) and verified
independently before merge.
- Homepage glows use radial gradients instead of blur filters (D-059).
- Contrast tokens, badge and avatar colours, preview semantics and heading order fixed.
- Microphone errors are plain language; uploads carry the recorder's real MIME type; short
  recordings are rejected locally; `retryable` decides between "Record again" and a retry
  (D-060).
- `web/src/lib/api.ts` runs on `openapi-fetch` over the generated
  `web/src/lib/api/schema.d.ts` (D-062), keeping the `api` facade the tests mock.

**Verified (by Claude, independently of the handoff's own report):**
- web 96 tests, lint, `tsc`, build; `check_api_contract.sh` passes with the web client in it;
  the only `fetch(` is the client adapter.
- Homepage warm FCP **50 ms on `main` → 32 ms**, side by side with
  `docs/audits/phase-0/measure.mjs` (gate ≤ 38). Initial script +7.6 KB; +143 KB of prefetched
  route code after load.
- axe: 0 violations at any impact, 18 routes × 2 themes.
- Microphone in Chromium with **fake devices only**: denied, missing and busy each show plain
  copy, never the raw DOMException; a short recording makes no request; a normal one uploads
  `audio/webm;codecs=opus` with no filename; a one-word transcript asks for confirmation;
  no live tracks afterwards.
- A live walkthrough found no page errors, console errors or 5xx. It covered register and
  login through the UI, Run, Submit (hidden cases shown as hidden), an assessment, paths,
  analytics, leaderboard, profile, settings, system design and an interview turn.

**Left open:**
- `InterviewMessage.metadata_json` and `InterviewSession.report_json` are bare `type: object`
  in the spec, so they generate as `Record<string, never>` and the UI reads `kind` through a
  `never` type. Works at runtime; to be typed in Phase 4, which reworks interview messages.
- Real microphone, checked by Advait in Chrome (2026-10-07): live speech transcribed word for
  word into the answer, a blocked microphone showed the plain message, and a near-silent clip
  triggered the confirmation instead of appending "You". Advait also walked the site with
  VoiceOver: no problems found. Only Safari recording is still open (BACKLOG).
- Codex's evidence lives in `web/docs/ui-group-a/` (1.2 MB; not in the prod image).

### D-063 — Redis: shared rate limits, a bounded code-run queue, a cached leaderboard (closes F-19)

**Why:** three problems that needed shared state. Code-runner had no concurrency limit, so N
simultaneous submissions started N sandbox containers. Every limiter counted per process,
so a second instance would double every limit (F-19). And the leaderboard aggregated every
submission on each request, which no index helps (D-053). Redis is the 7th service,
approved in the roadmap.

**Decided:**
- **Redis 7** with `noeviction` (BullMQ requires it) and no persistence. Everything in it can
  be rebuilt; a restart only resets counters. 128 MB in dev, 48 MB / `mem_limit` 64m in prod.
  The host binding is 127.0.0.1:6380, kept off 6379 by the same convention as the other
  ports.
- **Code runs** go through BullMQ (`services/run-queue.ts`). There's a global concurrency cap
  (`CODE_RUN_CONCURRENCY`, default 4, `setGlobalConcurrency`), so adding backend instances
  doesn't raise it. The HTTP request still waits for its job, so the API and `web/` are
  unchanged. A job carries the hidden test cases, so it's deleted as soon as its result is
  read. BullMQ's age purge only runs when another job completes, so it would otherwise have
  left the last jobs' data in Redis indefinitely. A saturated queue (90 s) or an unreachable
  Redis is a retryable 503. With `REDIS_URL` set, runs never bypass the queue, or an outage
  would silently remove the cap.
- **Backend rate limits** use a Redis store behind `FallbackStore`: while Redis is unreachable
  they count in memory, which is the old per-instance behaviour. Not failing open (no login
  limit at all) and not failing closed (everything a 429). `rate-limit-redis` loads its Lua
  scripts in its constructor, so Redis being down at boot was an unhandled rejection that
  exited Node. Seen live; handled, and pinned by a test.
- **F-19:** `RedisFetchLimiter` in the ai-service has the same checks, order and messages as
  the in-memory one, but check and reserve run as **one Lua script**, which also fixes a race
  in the in-memory `acquire` (check, unlock, then increment). In-flight slots are leases that
  expire, so a crashed worker can't hold one forever. If Redis is down, live fetching is
  denied; it's optional, and the question uses local context.
- **Leaderboard** pages are cached for 60 s under a version key. A new submission or an
  avatar change bumps the version, and any Redis failure falls through to the query.

**Found:** the ai-service dev image couldn't be built from scratch. D-054's `.dockerignore`
excluded `requirements-dev.txt`, which the dev `Dockerfile` installs, so
`docker compose up --build` failed for the ai-service on a fresh clone. CI only builds prod
images, so nothing noticed. Fixed.

**Verified:**
- **Load test** (`scripts/load_test_run_queue.py`): 20 simultaneous runs of a solution that
  sleeps 1.5 s. Live sandboxes were sampled by `docker ps` every 100 ms, independently of the
  backend.

  | | Peak sandboxes | Wall time | p50 latency |
  |---|---|---|---|
  | `main`, no queue | **20** | 4.3 s | 2.3 s |
  | Queue, cap 4 | **4** | 11.3 s | 6.3 s |

  All 40 runs returned 200 with correct results. The cap costs burst latency by design.
- **Redis stopped:** runs → 503 `retryable` in 5.0 s (the enqueue timeout); reads,
  leaderboard and login → 200 (limits on memory); the backend stays up. Redis back → runs
  recover with no restart. **Backend booted with Redis down:** no crash; the queue came up by
  itself once Redis started, and the load test passed again.
- **Leaderboard:** miss 29 ms, hit 3 ms. A Run leaves the version alone, a Submit bumps it,
  and the new user is ranked on the next read.
- **Real Redis 7:** the Lua limiter reserves, releases, enforces cooldown and the global cap.
  0 job records left after a load run.
- **Tests:**
  - backend 241 (+13): queue cap, error mapping, saturation, job purge, cache, the fallback
    store, and boot with Redis down. 235 + 6 skipped without `REDIS_TEST_URL`.
  - ai-service 435 (+17): both limiter backends against one contract, two instances sharing
    a budget, 20 threads racing for the last slot (exactly one wins), lease expiry, Redis
    down.
- **Live:** `verify_phase7.py` 46/46 and `verify_resume_isolation.py` 40/40 on the queued
  stack, 0 OpenAPI violations. Prod image boots with and without `REDIS_URL`.

### D-062 — An OpenAPI contract for both APIs; generated types; the field FastAPI dropped

**Why:** `web/` hand-mirrors the Express API and Express hand-mirrors the ai-service, so
any rename was silent until something broke at runtime (F-09). Phase 2 of Group A.

**Decided:**
- **Express:** `backend/openapi/openapi.yaml` (OpenAPI 3.1, 45 operations) is the
  contract, enforced from four sides:
  1. The route-test harness validates **every response** it receives (status and body).
  2. `openapi-contract.test.ts` checks the spec against the routes actually mounted
     (`routes/index.ts`, now the single mount table), in both directions. It also checks the
     spec is valid OpenAPI 3.1 and that every protected operation documents a 401.
  3. `OPENAPI_VALIDATE_RESPONSES=1` (dev only) validates every live response as serialised
     and logs `openapi_violation`.
  4. The spec is served at `/api/openapi.json`; the prod image ships it and the smoke test
     fetches it.
  Objects the LLM produces require their documented fields and allow extras, because
  `JsonOutputParser` doesn't enforce the model.
- **FastAPI:** the 11 endpoints Express calls now document their 200 bodies with
  `responses=`, not `response_model`, so nothing is filtered or re-validated. The spec is
  committed as `ai-service/openapi.json`, and a pytest test fails when it's stale.
- **Express ↔ FastAPI:** `backend/src/generated/ai-service.ts` is generated from that
  snapshot (`npm run gen:ai-types`). `ai.service.ts` aliases its types to it and builds every
  request body as a typed object literal, so an unknown or misspelled field fails `tsc`.
  Test files weren't type-checked at all (`tsconfig.json` excludes them); `npm test` now runs
  `tsc -p tsconfig.test.json` first, so typed fixtures guard the contract too.
- **`web/`:** `npm run gen:web-client` writes `web/src/lib/api/schema.d.ts`, used with
  `openapi-fetch`. I don't edit `web/`, so GPT runs it and adopts the client in UI A; until
  that file exists, the CI check skips it with a notice.
- **CI:** `scripts/ci/check_api_contract.sh` regenerates both outputs and fails on any diff.

**Found:**
- **The interviewer never received the previous answer.** The backend sent `previousAnswer`;
  FastAPI's model is `previous_answer`, and pydantic drops unknown fields. Typing the body
  produced exactly that compile error. It isn't switched on here: the ai-service appends
  the answer to the retrieval query, which changes every later stage's retrieval relative to
  the measured baseline. The field is now simply not sent, so behaviour is unchanged. Whether
  to condition on it is in BACKLOG for Phase 5, measured with the eval harness.
- Existing drift the spec now states correctly: `assessments.score` is a NUMERIC string
  (`web/` types it `number | null`); `liveIngestion` is often just `{ triggered, reason }`;
  report stage scores arrive as numbers although the parser model says string.
- Four route-test fixtures returned rows or AI replies missing fields that real responses
  always have. They're now complete. Test data changed; no assertion did.

**Verified:**
- backend 228 tests (+7 contract), typecheck of tests included; ai-service 418 (+2);
  `tsc`, build and the CI drift script clean.
- Live, with `OPENAPI_VALIDATE_RESPONSES=1`: the 82-check contract smoke, `verify_phase7.py`
  46/46 and `verify_resume_isolation.py` 39/39. About 300 real responses, **0 violations**.
- Each guard fails when its target is broken: a spec path removed (2 tests fail); an
  unmounted-in-spec route added (1); a handler renaming `test_case_count` (1); a FastAPI
  field renamed without re-export (snapshot test fails); renamed and regenerated (`npm test`
  fails at the typed fixture); snapshot changed without regenerating types (drift script
  exits 1).
- The generated web client type-checks a sample `openapi-fetch` usage, narrows the answer
  outcome by `action`, and rejects `language: "cobol"`.
- Prod image: `openapi/openapi.yaml` present; `GET /api/openapi.json` → 200 with no database.

### D-061 — Routes, services, repositories: SQL and business rules leave the route files

**Why:** the 11 route files (2,775 lines) held every SQL statement and most business rules
next to HTTP parsing. `interviews.routes.ts` alone was 669 lines with the interview state
machine inline. That's the "if/else chain in a route file" the backlog called out, and it
blocks what comes next: OpenAPI (Phase 2) wants thin, typed handlers, and Redis/BullMQ
(Phase 3) needs a seam where caching and queueing go.

**Decided:**
- **`src/repositories/`** (11 files) holds all SQL, moved **verbatim**. The route tests' fake
  DB matches SQL text, so an unchanged statement keeps every existing test meaningful.
  Functions that can run in a transaction take `db: Queryable` first.
- **`src/services/`** holds the rules and orchestration: the interview turn (claim, follow-up,
  advance, complete), report storage and scoring, assessment deadlines and scoring,
  submission run/submit/record, auth, stats. Services report expected failures as
  `DomainError(status, message, extra)` and own every `withTransaction`.
- **`src/routes/`** (1,032 lines) parse and validate input, call one service function, and
  map errors. AI error mapping stays in the routes, because it differs by endpoint (speech
  passes 4xx through, recommendations pass the status through, the rest return 503).
- The code-runner call moved to `services/code-runner.client.ts`, which reads
  `CODE_RUNNER_URL` per call, not at module load.
- `architecture.test.ts` fails if a route imports `db` or contains SQL, if a service
  contains SQL, or if a repository imports a service.

**Not changed:** no endpoint, status code, message or response shape. Log labels changed in
two places: the resume upload's three stage labels became one "Upload resume error", and the
code-runner messages moved into the client.

**Verified:**
- backend 221 tests: the 183 existing ones **unmodified**, plus 38 layering checks. `tsc` and
  build clean. The guard fails when the old leaderboard route is swapped back in.
- Live: `verify_phase7.py` 46/46, `verify_resume_isolation.py` 37/37.
- **Differential contract check:** one script hit every endpoint's happy and error paths
  (82 checks: auth, problems, bookmarks, run/submit/review, paths, assessments, users,
  interviews, recommendations, logout-all). It ran against `main` and this branch on the same
  stack, recording status, error text, response shape and key values. Every check matched,
  except the concurrent double-answer, which timed out client-side when a follow-up
  generation took 112 s. Rerun with a longer timeout, it gave 200 + 409 with one turn
  recorded, as on `main`.

### D-060 — A rejected recording is the caller's error, not an outage; transcription leaves the event loop

**Why:** the Phase 0 microphone audit found that a recording the provider rejects (too short,
unreadable, the wrong container) reached the browser as **503, `retryable: true`**. The ai-service
mapped every provider exception to 503, and the backend's `sendAIServiceError` turned every AI error,
including 4xx, into a retryable 503. Users were told to retry audio that can never succeed. The
same audit found that `_transcribe_audio` makes a synchronous OpenAI call inside `async`
endpoints, blocking the ai-service event loop, and with it every RAG and interview request on that
worker, for the whole transcription.

**Decided:**
- ai-service: transcription runs in the threadpool. Provider errors are classified: rejected audio
  → 422 with an actionable message, rate limit → 429, anything else → 503. An empty transcript →
  422; a non-audio `mimeType` → 400; over 25 MB → 413, the last two before any provider call. The
  upload filename's extension now follows `mimeType`, because Whisper detects the format from it and
  a Safari `audio/mp4` recording named `.webm` is rejected.
- backend: the two speech routes pass 400/413/422 through with `retryable: false`. Other AI errors
  keep the existing 429/503 mapping. This is scoped to speech: elsewhere, a 4xx from the ai-service
  would mean the backend sent bad input, a different problem.
- The browser side (plain-language `getUserMedia` errors, sending the real `mimeType`, not
  uploading empty recordings, honouring `retryable`) goes in the UI A handoff.

**Verified:**
- ai-service +11 tests (416); 9 of them fail against the old router. One asserts the provider call
  runs off the event loop.
- backend +5 route tests (183); 4 of them fail without the mapping. `tsc` clean.
- Live through the backend: random bytes went to the real provider and came back as 422
  non-retryable (previously 503). `text/html` → 400; bad base64 → 400.
- Browser (Chromium 153): permission denied shows the raw "Permission denied" (copy fix specified).
  Granted records, transcribes and releases the tracks, including when navigating away
  mid-recording.

### D-059 — The homepage regression is blur raster cost; UI A gates on FCP, not warm load

**Why:** D-052 recorded a rise in local homepage warm load from 24.2 to 35.1 ms and 14.7% more
decoded script, with no cause. Phase 0 investigated. The full write-up is in
`docs/audits/phase-0.md`.

**Found:**
- **The extra bytes aren't on the critical path.** The homepage's own scripts grew 2.9%. The rest is
  code for the 11 linked routes, which Next prefetches after load and which grew as the interview
  and other pages were built out (`be6e344`, `cec060b`). They don't change load timing.
- **The time arrived in one commit, `b6d4824` (the landing redesign).** HEAD with the old
  `page.tsx` swapped in matches the baseline exactly. The cost is large `filter: blur()` layers
  (two on-screen 384 px `blur-[130px]` blobs and a `blur-3xl` glow under the preview). They double
  the raster work before first paint (66 → 130 ms), so FCP went from 36 to 60 ms cold.
- **Warm `loadEventEnd` rose for a different reason.** The new page's heavier first layout makes
  Chrome paint a frame before the last bootstrap chunk runs, and the load event waits for that
  chunk. The page doesn't paint later because of this; the frame just lands inside the measured
  window.

**Decided:**
- The fix is specified for UI A: draw the glows as `radial-gradient`s instead of blurred layers.
  Prototyped, this takes raster to 27 ms and warm FCP to 32 ms (baseline 38).
- **UI A's exit criterion is now "homepage warm FCP ≈ baseline (≤ 38 ms)", replacing "warm load ≈
  baseline".** Warm `loadEventEnd` stays about 6 ms over the baseline even with the fix. Only
  reverting to a lighter homepage removes it, and it isn't user-visible. Advait approved the change
  on 2026-10-06.
- Disabling prefetch of sign-in-only routes for guests is optional. It saves bytes, not time.

**Method note:** measure builds side by side, interleaved, and report medians. Single runs of
three navigations, as in Phase 7, can't separate a 4 ms effect from host noise. Phase 0's
`measure.mjs` does it this way.

## 2026-09-22

### D-058 — Recorded: the end-to-end verification rounds and the README demo GIFs (2026-09-21)

These shipped on 2026-09-21 but were only written up in `BACKLOG.md`. That file holds only unbuilt
work, so the record moves here.

**Verification, both rounds green, the first end-to-end run the project had.**
- **Round 1, correctness:** the full stack from clean volumes; the then-11 migrations applied in
  order to an empty database; every seed script; 581/581 tests; lint, backend `tsc` and web
  `next build`. Then an 18-step walkthrough: register → solve in all four languages → four-stage
  interview → report → assessment → learning path → analytics → leaderboard. The eval re-run
  reproduced the recorded numbers (nDCG 0.899, MRR 0.917, hit rate 0.952).
- **Round 2, resilience:** resume isolation 29/29, including the deletion purge and every
  malformed-PDF class. Malformed input returns the right 400/404/401. Chroma down and code-runner
  down both degrade to a retryable 503 while the services stay healthy. An adversarial infinite loop
  ends as Time Limit Exceeded with zero leaked containers. `verify_phase7.py` 46/46.
- **Findings:**
  1. The recorded eval numbers only reproduce via `app.ingest.reindex --rebuild` from
     `ai-service/.corpus_cache`, which isn't tracked, so a clean clone can't reproduce them without
     a live re-fetch. Decided: not fixed; low priority.
  2. An unreachable code-runner returned 500 instead of a retryable 503. Fixed in PR #8.
- **Not exercised:** the live-fetch spend caps (F-19; they need Gemini grounding quota, which 429s
  on the free tier, F-20) and the 600-run `verify_problems.py` (verified once under Phase 7).

**Demo:** two README GIFs (the coding workspace and a resume-grounded interview) were captured
against the live stack with Playwright, in `docs/assets/`. A produced video was deliberately
skipped. The GIFs stand in for the live link that no longer exists (D-004), with no quota to run out
and no dead link to rot.

### D-057 — Hidden test cases stay hidden, the assessment timer is enforced, multi-write routes are transactional

These close the three items D-056 found and left open.

**Hidden test cases.** `GET /problems/:id` returned the whole suite, so every hidden case could be
read off the API and hard-coded. Now:
- `services/test-cases.ts` defines the first 4 cases as the public examples (what Run uses).
- The problem API sends only those examples, plus `test_case_count`.
- Submit results attach input and expected output to the examples and to the **first failing
  hidden case** (as LeetCode does, so the user can debug it). Every other hidden case is reduced to
  `{ passed, hidden: true }`. A passing hidden case's actual output is dropped too, because a passing
  output *is* the expected answer.
- The web problem page used to render submit results from the full suite it fetched. It now renders
  from each result's own fields and labels the rest "Hidden test case".

**Assessment timer.** The page stopped work at zero, but the API still accepted a solution linked
after time ran out. `/solve` now refuses once
`NOW() > started_at + time_limit + 30 s`. That's computed by Postgres, so the deadline uses the same
clock as `started_at`; the 30 s absorbs a submit made in the last second. Submitting the assessment
itself stays allowed after the deadline; it just can't count late work.

**Transactions.** A new `db.withTransaction` helper, applied where one request makes several writes
that must land together:
- **`/answer`.** The turn now commits in one transaction. It starts by **claiming the turn**: an
  UPDATE that only matches while the session is still on the stage and turn count the answer
  responded to. A failure part-way rolls the whole turn back. A double submit (two tabs, a retry)
  records once; the loser gets a **409** instead of advancing the interview twice.
- **Creating an interview:** the session row plus its opening question.
- **Storing a report:** the report plus its score rows.
- **Creating an assessment:** the assessment plus its problem rows. A partial insert here used to
  be a permanent 500 on `GET /assessments/:id`.
- LLM calls and code execution stay outside the transactions, so no connection or row lock is held
  across them.

**Caught while doing it:** inside a transaction `NOW()` is frozen. The answer, its evaluation and
the next question would have shared one `created_at`, and the transcript (`ORDER BY created_at`)
would have come back in arbitrary order. Message inserts now set `created_at = clock_timestamp()`.

**Verified:**
- backend 178 tests (+8), each fix's test failing with the fix removed: claim guard, redaction,
  example-only problem API, timer, frozen `NOW()`. web 59, code-runner 48, ai-service 405 = **690**.
- Live: the problem API sent 4 of 50 cases. A wrong submit showed the 4 examples and the first
  failing hidden case, with the other 45 as pass/fail only. A link 61 min into a 60-min assessment
  → 400; inside the 30 s grace → 200. Two concurrent answers to one question → 200 and 409; the
  session advanced once; the transcript came back in order with 4 distinct timestamps.
- Browser: the problem page renders examples and "Hidden test case" rows.
- `verify_phase7.py` 46/46, `verify_resume_isolation.py` 36/36.

### D-056 — Route-level backend tests; the five bugs they found

**Why:** the backend had unit tests for helpers and middleware, but none for the routes that hold
the product: `interviews.routes.ts` (631 lines), submissions, assessments, users and problems. Their
400/404/503 behaviour was checked only by the live `verify_*.py` scripts.

**Decided:** `src/__tests__/helpers/harness.ts` mounts a real router over HTTP, behind the same
middleware as `index.ts` (the 8mb JSON limit and global `optionalAuth`). It replaces Postgres with a
**strict** scripted fake: a query no handler claims throws, so a route can't run unexpected SQL and
still pass. The AI service is mocked with its real `AIServiceError`, so the status mapping is what's
under test. Submissions talk to a stand-in code-runner on a real socket, so the unreachable-runner
path is the real `fetch` failure. There are 78 new tests.

**Bugs the tests found, all fixed and pinned by tests:**
1. **The interview report was regenerated on every page view.** Each reload cost an LLM call and
   inserted another set of score rows, which inflated analytics. Migration 014 adds
   `interview_sessions.report_json`: the first generation is stored and served from then on. The
   store is conditional (`WHERE report_json IS NULL`), so of two concurrent first loads only one
   records scores, and the other serves the winner's copy. Live: first load 4.1 s, repeats 12–14 ms,
   scores +5 once, one `interview_report_chain` call.
2. **Assessment scores could be faked.** `/assessments/:id/solve` accepted any `submissionId`:
   another user's passed submission, or the caller's own passed solution to a different, easier
   problem, which was full marks either way. It now requires the caller's own submission for that
   problem (404 / 400). Verified live, plus the real happy path: a reference solution through the
   code-runner, linked, scored 100.
3. `POST /submissions` sent a **malformed `problemId`** to Postgres (a 500 from the uuid cast), and
   sent an **unsupported language** to the runner. The latter was stored as a submission and came
   back as a misleading "Code runner unavailable". Both, and an unknown `mode`, are now 400 before
   any I/O.
4. `POST /assessments` with a non-numeric `problemCount` or `timeLimitMinutes` produced `LIMIT NaN`,
   which Postgres returned as a 500. An unknown `difficultyMix` fell through to a query as well. All
   are now 400.
5. The unknown-company error still listed "amazon, google, meta, apple". It's now built from
   `COMPANIES` (10).

**Found, not fixed (in `BACKLOG.md`):** the assessment timer is advisory, since nothing server-side
rejects a link or submit after time runs out. `GET /problems/:id` returns the full hidden test
suite. The writes in `/answer` aren't in a transaction, so a mid-sequence failure can leave a
partial turn.

**Verified:**
- Tests: backend 170 (92 + 78; each fix's test failed before the fix), web 59, code-runner 48,
  ai-service 405 = **682**. tsc and build clean.
- Live: each fix behaves as above, and migration 014 is idempotent.
- `verify_phase7.py` 46/46 and `verify_resume_isolation.py` 35/35.

### D-055 — Token revocation via token_version; the backend no longer crashes when Postgres drops connections

**Why:** JWTs lived 7 days in `localStorage` and nothing could invalidate them. A password reset or
change left every existing session working, and a deleted user's token still passed `requireAuth`,
which never looked at the database. Separately, the web client never handled a 401: a dead token
left the user on error screens instead of sending them to login.

**Decided:**
- **Migration 013** adds `users.token_version`. Tokens carry it as a `tv` claim. `requireAuth` and
  `optionalAuth` compare it with one primary-key lookup; a mismatch, a missing `tv`, or a deleted
  user is a 401 with `code: "session_invalid"`.
- **Tokens issued before this ship are rejected** (they have no `tv`), which forces one re-login.
  Chosen over treating them as version 0, which would have kept every old token alive until its
  owner's next reset. Nothing is deployed, so the cost is nil.
- **What bumps the version:** password reset (ends every session). Password change (ends every
  other session, and returns a fresh token so the current tab stays signed in). The new
  `POST /auth/logout-all` (ends every session, including the caller's).
- **No in-process cache** of versions: a cache would keep a revoked token alive on other instances
  for its TTL, which is F-19's per-instance trap again. The auth result is memoised on the request,
  so the global `optionalAuth` plus a route's `requireAuth` still cost one lookup.
- **Database unreachable → 503 `retryable`, never 401.** A blip must not sign everyone out.
- **Revoked token on a public route → anonymous, not 401**, so public pages keep working.
- `problems.routes.ts` had its own `getOptionalUserId` that decoded tokens by hand. It would have
  skipped the revocation check, so it now uses `optionalAuth`.
- **Web:** `request()` signs out (clears the token, goes to `/login?expired=1`, which shows "Your
  session ended") **only** on `session_invalid`. An ordinary 401, like "current password is
  incorrect", stays a form error. Settings stores the token returned by change-password and adds a
  **Sign out everywhere** button.

**Found while verifying: the backend died whenever Postgres dropped its connections.** Stopping
Postgres to test the 503 path killed the backend process. `pg` emits `error` on the pool when the
server terminates an idle connection, and with no listener Node treats that as an uncaught
exception. In prod that means every Postgres restart, failover or RDS maintenance window takes the
API down until the container restarts. `db.ts` now logs the event instead. With the database
stopped, requests get a clean 503. It recovered 2 s after Postgres returned, with the same token
still valid.

**Verified:**
- backend 92 tests (80 + 11 revocation + 1 db). The revocation tests fail 4/11 with the version
  check removed, and the db test fails without the listener.
- web 59 tests (55 + 4). The "ordinary 401 keeps the session" test fails with the code check
  removed.
- tsc and lint clean; `next build` clean.
- Live, 22/22: legacy token rejected with the session code; change-password revokes the other
  session and returns a working token; a wrong current password is a 401 that keeps the session; a
  reset revokes all three open sessions; logout-all revokes the caller and the others; a revoked
  token on `/problems` → 200 anonymous; a deleted user → 401.
- Database stopped → 503 retryable, backend stays up.
- Browser: a revoked token in storage → `/login?expired=1` with the notice and the token cleared.
  Settings → Sign out everywhere → login, and the token is 401 on the server.
- `verify_phase7.py` 46/46, `verify_resume_isolation.py` 33/33, migration 013 idempotent.

### D-054 — CI builds and smoke-tests every production image; ai-service stopped shipping its .env

**Why:** CI ran unit tests, lint and `tsc`, but never built a `Dockerfile.prod`, so a broken prod
image would only have been found at deploy time. Building them found two real defects:

- **The ai-service prod image contained `/app/.env` with both provider API keys**, plus `tests/`,
  `.pytest_cache`, `.corpus_cache` and `.DS_Store`. Its `Dockerfile.prod` is single-stage with
  `COPY . .`, and no service had a `.dockerignore`. Anyone with the image had the keys. The backend
  and code-runner images were safe only by luck: they're multi-stage, so `.env` reached just the
  builder stage (which still sits in the local build cache).
- **The backend prod image omitted `problem_editorials.json`.** `seed_problems.ts` checks for the
  file with `existsSync` and silently falls back, so seeding in prod would have given all 150
  problems no editorial (undoing the fix for F-22 without any error).

**Decided:**
- Every service gets a `.dockerignore` that keeps `.env` out. `web/` is the deliberate exception:
  its `.env` holds only `NEXT_PUBLIC_API_URL`, which `next build` inlines into the client bundle, so
  it's public by definition. `web/.dockerignore` says never to put a secret there.
- A `prod images` CI job builds all four images (with a GitHub Actions layer cache), validates
  `docker-compose.prod.yml`, and runs `scripts/ci/smoke_prod_images.sh`. That script checks image
  **contents** (no `.env` in any image, the four backend data files present, ai-service dev files
  excluded) and **boot** (each image answers its health route with no database, vector store or
  keys; the backend exits 1 without `JWT_SECRET`, locking in D-053). A `sandbox` matrix builds the
  four sandbox images.
- CI writes placeholder `.env` files before building. Checkouts don't have them (they're
  gitignored), so without this the no-`.env` check could never fail in CI. It would pass for the
  wrong reason.
- Smoke failures are also raised as `::error` annotations. GitHub hides job logs from anyone not
  signed in; annotations appear on the PR checks summary and are readable through the public API.
- The job runs on every push like the others: the repo is public, so Actions minutes are free.

**Verified:**
- Locally: 16/16 smoke checks pass. Restoring the old ai-service build context fails 4 checks with
  exit 1.
- In CI: green on the branch. A throwaway branch that re-introduced the editorials omission went
  **red** at the smoke step, with the annotation
  `backend: problem_editorials.json missing from image`.
- The layer cache works within a branch: prod images 378 s cold → 157 s warm, sandboxes about
  50 s → 12–23 s. GitHub's cache is per branch, so a new branch's first run is cold, unless `main`
  has already populated the cache.
- Action versions: `build-push-action@v7` and `setup-buildx-action@v4`, bumped after the first run
  warned that v6/v3 target the deprecated Node 20.

**Not fixed, noted:** prod seeding still needs the README's workaround, a global `ts-node` install,
because the backend image ships only `dist/`.

### D-053 — Backend hardening: no default JWT secret, per-user API limiting, auth limiters, query indexes (closes F-23)

**JWT secret fails closed.** `auth.ts` used to fall back to `"dev-secret-change-me"` when
`JWT_SECRET` was unset, so a deploy that forgot the variable came up healthy and accepted tokens
anyone could mint for any `userId`. `resolveJwtSecret()` now rejects a missing secret, the old
published default, and anything under 32 characters, and `index.ts` calls it before listening, so
the process exits 1 at boot instead. The check doesn't depend on `NODE_ENV`, because nothing in this
repo sets it (not even `Dockerfile.prod`). Verification is pinned to HS256. Tests get a valid secret
from `vitest.config.ts`.

**F-23 closed.** `optionalAuth` now runs before `apiLimiter` on `/api`, so a valid Bearer token keys
the bucket on the user. A forged or expired token falls back to the IP key, so nobody can spend
someone else's budget.

**Auth-specific limits.** `/auth/login` allows 10 *failed* attempts per IP per 15 minutes
(`skipSuccessfulRequests`, so a user who mistypes and then gets in is never counted). Register,
forgot-password and reset-password share 20 per IP per hour. Before this, the only limit on
credential guessing was the global 500 per 15 minutes. When the login limit trips, it blocks that
IP entirely, including correct passwords, until the window ends. That's the intended trade-off.

**`TRUST_PROXY`.** In prod, behind Nginx, `req.ip` is the proxy's address, so every IP-keyed bucket
would have been one global bucket. Set `TRUST_PROXY=1` in `backend/.env` when running behind Nginx.
Leave it unset when clients connect directly, because trusting `X-Forwarded-For` there lets anyone
choose their own IP.

**helmet** adds the standard security headers and removes `X-Powered-By`. Its
`Cross-Origin-Resource-Policy: same-origin` does not affect the web app, because CORP isn't enforced
on CORS-mode fetches. A cross-origin fetch from :3002 was checked live.

**Migration 012: nine indexes.** Before this there were only six secondary indexes, and Postgres
doesn't index foreign keys automatically. Measured on 200k synthetic submissions, 20k sessions and
200k messages inside a transaction that was rolled back: submission history 17.8 → 0.04 ms,
per-problem solved flags 73.7 → 0.10 ms, interview transcript 10.3 → 0.04 ms, reset-token lookup
now uses an index. **The leaderboard did not improve (57 → 66 ms, noise).** It aggregates every
submission, and no index changes that. It needs a cached or materialised result, which is the
Redis item in the backlog.

**Verified:** backend 80 tests (73 + 7 new), `tsc` clean; live boot refuses missing, default and
short secrets; two users on one IP drew from separate buckets (A 499→478 after 20 requests, B
499→498); 11th failed login → 429 while 12 successful ones passed; 21st auth-write → 429;
`verify_phase7.py` 46/46; `verify_resume_isolation.py` 32/32; migration 012 is idempotent.

## 2026-09-20

### D-052 — Secondary pages distinguish resource failure from missing data

**Shipped in UI Phase 7:** Leaderboard, public profile, and settings now present
explicit loading, empty/missing, and error states with local recovery. Failed
leaderboard pagination retains the successful page; the public-profile 404 is not
misreported as a network failure. Settings preserves account and password form state
on failure and checks the encoded avatar size against the backend's actual limit.
Six remaining major routes gained local render-error recovery. No API contract,
credential, avatar persistence, or native mobile behavior was changed.

**Verification:** Fifty-five web tests, lint, TypeScript, and an isolated production
build passed. Chrome recorded 94 route observations, five focused states, and 16
verified screenshots across website widths and themes with no browser errors or
failed requests. Final production homepage warm-load mean was 35.1 ms versus the
Phase 0 local 24.2 ms, and decoded script resources grew 14.7%; this is a
directional performance regression to track, not a field measurement. The site
remained on port 3002, including a brief same-port production measurement. No paid
AI endpoint was called. See [`ui-ux/phase-7.md`](ui-ux/phase-7.md).

## 2026-09-19

### D-051 — Interview answers reconcile against the transcript before retry

**Shipped in UI Phase 6:** Interview answers now use a multiline composer. The UI
keeps the draft until a candidate message for the current question is observed in the
server transcript. If the POST succeeds but the following GET fails, or the POST
outcome is uncertain, the next action refreshes the conversation rather than issuing
another answer POST. A newly created session with a failed initial transcript load
also retries the GET without creating a second session. This preserves the existing
four-stage and follow-up contract while avoiding a duplicate answer from a UI retry.

The system-design result gives the diagram a full-width, theme-aware area and a text
list of its components and connections. Layout is horizontal on wide screens and
vertical on narrow website widths. Reduced motion removes edge animation. Analysis
errors retain the written draft, **Edit design** keeps it for revision, and **Try
another** clears it. No native mobile client was added.

**Verification:** Forty-eight web tests, lint, TypeScript, and an isolated production
build pass. Chrome recorded 43 observations and 12 unique screenshots with no overflow,
clipped controls, nested interactions, page exceptions, or failed requests. A fixture
run completed all four interview stages and a follow-up, displayed the report, and
downloaded its PDF. Local authenticated interview listing and design validation
returned 200 and 400. Two diagnostic design-analysis requests reached the local AI
service before the browser fixture route was corrected; the final matrix made no
further AI calls. See [`ui-ux/phase-6.md`](ui-ux/phase-6.md) for evidence and limits.

## 2026-09-17

### D-050 — Coding workspaces preserve drafts, deadlines, and accepted submissions

**Shipped in UI Phase 5:** Problem detail and timed assessments now use stable
problem/editor panes. Below 768 CSS pixels, the responsive website exposes an explicit
pane switch while both panes remain mounted, so changing views does not discard Monaco
state or active code. This is website reflow behavior only; the removed native mobile
client remains out of scope.

The shared editor follows light/dark theme, does not steal focus during mount, and
reduces cursor/scroll animation with the user's motion preference. Problem code is kept
per language, latest submissions are restored without allowing stale requests to win,
and hints, editorials, AI-review eligibility, execution, and submission APIs remain on
their existing contracts.

Assessment code is keyed per problem and language, linked submission IDs are restored,
and the countdown derives from an absolute deadline. Deadline completion runs once and
waits for any in-flight problem submission and assessment link before finalizing. A
failed completion becomes a durable retry state rather than leaving a zero timer with no
recovery. Setup, history, partial problem loading, execution, and results distinguish
loading, empty, error, and completed outcomes.

**Verification:** Thirty-nine web tests, lint, TypeScript, and an isolated production
build pass. A self-asserting Chrome run records 32 observations and 11 unique screenshots
at 320–1440 CSS pixels in both themes. Real local Run, Submit, submission restoration,
assessment linkage, and final completion pass with no page overflow, clipped visible
controls, browser exceptions, or failed requests. Evidence and limits are in
[`ui-ux/phase-5.md`](ui-ux/phase-5.md).

## 2026-09-16

### D-049 — Discovery actions stay independent and path progress follows current membership

**Shipped in UI Phase 4 on 2026-09-16:** The problem catalogue combines search,
difficulty, topic, company, solved, and saved filters across the loaded 150-problem
dataset and reports the exact visible count. Every control has a visible label or
selected-state semantic, one action clears all filters, and failures, a true-empty
catalogue, and a no-match result remain distinct.

Problem navigation and bookmark mutation are sibling actions rather than nested
interactive elements. Bookmark requests are tracked per problem, so independent saves
can run together without silently ignoring another enabled control. Catalogue row delay
is capped at 120 ms; the final Chrome run showed the 150th row fully visible 645 ms after
navigation, and reduced-motion users receive no entrance movement.

Learning-path list and detail pages now provide semantic progress, local retries, clear
empty/missing states, and an explicit next problem. Detail requests are versioned so an
older slug response cannot overwrite the current route. Database summary counts join
`user_path_progress` to current `learning_path_problems`, excluding historical progress
for removed members. Counts are clamped defensively, zero-step paths omit invalid progress
ranges, and zero-based database positions display as steps 1 through N.

**Verification:** Twenty-eight web tests and 73 backend tests pass. The backend regression
fails if the current-membership join is removed. A self-asserting Chrome harness records
39 observations and ten unique screenshots across three routes, both themes, and
320–1440 CSS pixels, with no page overflow, clipped visible controls, nested interactive
elements, unexpected console errors, or page errors. The production comparison keeps
script counts unchanged and adds 0.7–1.0% decoded script bytes; route-ready changes are
small in absolute local time and are documented in [`ui-ux/phase-4.md`](ui-ux/phase-4.md).

## 2026-09-15

### D-048 — Progress failures remain distinct from real zeroes

**Shipped in UI Phase 3:** Dashboard profile, statistics, activity, and recommendation
requests now have independent loading, success, stale, and failed states. A failed
statistics request displays unavailable values rather than zero progress, and each
retry calls only its owning endpoint. The dashboard prioritizes one coding action,
then shows an honest progress snapshot, activity history, practice suggestions, and
secondary practice modes.

**Analytics meaning:** The page describes the backend values as they are actually
computed: unique solved problems by difficulty, passed-problem records by day, solved
problem counts by topic, and weekly submission acceptance. Topic counts are no longer
called “strength.” Date-only API values are formatted in UTC so users west of UTC do
not see the previous date. Empty, failed, and partially populated responses render as
different states, and a failed response never becomes “No coding progress yet.”

**Accessible visualization policy:** Charts use theme tokens and pair every populated
graphic with a keyboard-operable data table. Sparse topic data uses labeled bars rather
than withholding a chart. The activity heatmap totals only its visible period, hides
future cells, exposes one roving tab stop with arrow-key navigation and focus/pointer
tooltips, and includes a chronological active-day list. Its 24-pixel target spacing
supports touch, while narrow layouts open on the latest week with weekday labels pinned
in view. Recharts animation is disabled when reduced motion is requested.

**Verification:** Twenty-two frontend tests pass, including local retry isolation,
failed-versus-empty analytics, exact partial-data totals, stable date formatting, and
heatmap keyboard behavior. The final deterministic Chrome run records 27 observations
and nine unique screenshots across 320–1440 CSS pixels and both themes. It found no
page overflow, clipped visible controls, nested interactive controls, unexpected console
errors, or page errors. Four deliberate 503 resource diagnostics correspond to tested
failure states. Lint, TypeScript, and a production build pass.

The final production comparison against the Phase 2 commit kept 28 scripts and added
14,405 decoded bytes (0.7%). Analytics stayed within roughly -1% to +12% after response
across repeated samples. The richer dashboard added roughly 7–11 ms of local load work;
the relative increase was 22–35% because the control completes in about 32–33 ms after
response. The final sample improved layout shift by about 0.002. These are local
directional measurements rather than field Web Vitals. Evidence and limits are in
[`ui-ux/phase-3.md`](ui-ux/phase-3.md).

### D-047 — Onboarding has one clear, truthful, and verified path

**Shipped in UI Phase 2:** The home page now explains InterviewForge through one
primary practice action, three capability summaries, a four-stage interview loop,
and a responsive illustrative workspace built with HTML, CSS, and SVG. Signed-in
and signed-out destinations remain distinct without producing hydration errors.
Calls to action are semantic links rather than nested buttons and links.

**Authentication experience:** Login, registration, password recovery/reset, and
email verification now share one responsive shell with visible labels, field-level
errors, pending states, focus recovery, and durable outcome panels. Recovery copy
confirms only that a request was accepted; it does not claim delivery. The existing
backend verification endpoint is now connected to the browser flow, fixing token
links that previously opened a page without verifying the account. Verification
success also chooses the dashboard or sign-in action from hydration-stable auth state.

**Visual and accessibility decisions:** Light-theme status colors and the shared
action gradient were darkened enough to pass the measured text contrast checks.
Logo SVG gradient identifiers now remain unique when several logos share a document,
and decorative logos are hidden from assistive technology. The preview is explicitly
labeled illustrative and becomes static when reduced motion is requested.

**Verification:** Eighteen focused tests pass. The final Chrome run records 36
observations and 30 unique screenshots across 320–1440 CSS pixels and both themes,
with no horizontal overflow, clipped visible controls, nested interactive elements,
unexpected console errors, page errors, or signed-in home hydration errors. It also
completes a real disposable register → verify → recover → reset → sign-in flow against
the local API. Lint, TypeScript, and an isolated production build pass. Production
comparison keeps 29 scripts, adds about 2% decoded script bytes, and slightly lowers
the measured layout-shift sum; local navigation timings were noisy and are not field
performance claims. Full evidence and limits are in
[`ui-ux/phase-2.md`](ui-ux/phase-2.md).

### D-046 — Shared UI behavior is explicit, responsive, and hydration-stable

**Shipped in UI Phase 1:** The shared shell now provides a keyboard-visible skip link,
consistent focus treatment, reduced-motion policy, pre-paint theme initialization,
and semantic busy/error/empty-state primitives. Static cards no longer imply that
they are clickable; interactive cards opt into lift and glow. Buttons have explicit
variants, sizes, loading semantics, and `type="button"` by default. Inputs and password
fields can bind labels, hints, and errors through accessible descriptions.

**Navigation policy:** The eight primary destinations remain familiar, with “OA”
expanded to “Assessments.” The full navigation appears only where it fits (1320 CSS
pixels and wider); narrower layouts use the compact menu. Current nested routes use
`aria-current`, keyboard opening moves focus into the menu, and Escape closes it and
returns focus to the trigger. Authenticated account actions remain available in both
layouts.

**Hydration defect closed:** `Protected` now returns the same session-checking state
on the server and first client render, then reveals authenticated content or redirects.
The Phase 0 real-reload mismatch is absent in the final browser run: direct/reloaded
`/dashboard` and `/problems` produced zero hydration diagnostics. A visible
“Checking your session…” state replaces the blank initial frame.

**Verification:** Vitest, Testing Library, and jsdom provide ten focused behavioral
tests for controls, theme persistence, navigation, and server-render/hydration behavior.
The final Playwright run recorded 35 route/viewport/theme observations and 16 screenshots
at 320–1440 CSS pixels, including a 720-pixel reflow proxy for a 1440-pixel window at
200% zoom. It found zero horizontal overflows, clipped controls, console errors, or page
errors. Reduced motion left zero running infinite animations. Lint, standalone
TypeScript, and an isolated Next production build pass. Evidence and limits are in
[`ui-ux/phase-1.md`](ui-ux/phase-1.md).

**Going forward:** Page-specific phases should use these primitives rather than create
new local versions. The shared state panel exists now; migrating dashboard, analytics,
discovery, and workspace states happens in their owning phases so their behavior can be
tested with the relevant data and failure cases.

### D-045 — UI improvements use one branch, phase gates, and a recorded browser baseline

**Agreement:** The UI workstream is governed by `docs/UI_UX_PLAN.md`, independently
of the platform plan's phase numbers and old branch. All UI phases use
`feat/ui-ux-polish`, created from `main` at `a9c3fef`. Each phase has a goal,
at least three substantive iterations, a titled/body commit, and an explicit user
approval checkpoint. One PR is created only after all UI phases finish and the user
accepts the final checkpoint; review and required CI precede merge. The user requests
the current model name in commit attribution:
`Co-Authored-By: GPT-6 Astra <noreply@openai.com>`.

**Baseline:** Phase 0 leaves application code and dependencies unchanged. Lint,
standalone TypeScript, and an isolated production build pass. Browser verification
uses a separate Playwright/Chrome profile, explicitly authorized by the user after
native Chrome control proved intermittent. Evidence includes 62 screenshots, a
19-route inventory, five shared-layout widths, both themes, focused keyboard/theme/
reduced-motion checks, and local production homepage measurements. See
[`ui-ux/phase-0.md`](ui-ux/phase-0.md) for commands, limitations, and data provenance.

**Existing defects exposed:** Navigation clips at intermediate widths; mobile Escape
does not close the menu; reduced-motion preference still leaves four infinite
animations; failed recommendations render an empty panel and failed analytics look
like no activity; phone workspace toolbars clip controls. Authenticated reloads
also emit hydration mismatches at `Protected`, reproduced after real form login.
The guard reads local-storage authentication during initial render, unlike the
server; correcting its initial rendering belongs in UI Phase 1 while preserving
access checks. Analytics fixture dates also reveal a local date-label shift.

**Verification lessons:** Initial about:blank local-storage errors came from the
audit harness, not the app. Origin-scoped browser storage state removed those errors.
Screenshots with CSS animations disabled can still capture Recharts halfway through
JavaScript animation; populated charts were recaptured after settling. AI-backed
recommendations are a labeled 503 fixture, and populated chart/leaderboard data are
synthetic. No paid model calls were needed. None of these baseline findings is
claimed fixed in Phase 0.

## 2026-09-14

### D-044 — Company tags are curated in one file; every problem has an editorial (closes F-21, F-22)
**Company tags (F-21).** The generated tags put Amazon on 149 of 150 problems, so filtering by it
barely narrowed anything. Every problem is now tagged by hand:
- `scripts/problemgen/curation.py` (`COMPANY_TAGS`) is the single source of truth for all 150 problems,
  including the original 42 that no generator owns. 3–5 companies each, only the 10 interview
  companies, most-associated first. Goldman Sachs and Yelp are gone.
- `common.upsert_problems` takes tags from that table and ignores the spec. A slug with no entry is an
  error, not a silent fallback. The 108 inline `companies=` in the batch specs were removed, since
  keeping them would suggest they still do something. `apply_curation.py` writes the table into
  `leetcode_problems.json`.
- Proven: regenerating all five batches reproduces the curated JSON **byte for byte**.
- A Python dict literal silently keeps the last of two identical keys. The first draft listed `min-stack`
  twice and nothing complained, so `validate()` now parses its own source and rejects duplicate slugs.
- Counts: Amazon 91, Google 87, Microsoft 61, Meta 57, Apple 42, Bloomberg 42, Uber 36, Adobe 32,
  LinkedIn 27, Airbnb 20. The first pass still had Amazon on 127, because the biggest name is the easy
  default when curating, so it was rebalanced once more. Tags remain approximate, just no longer
  indiscriminate.

**Editorials (F-22).** `backend/problem_editorials.json` holds one per problem, written in our own words:
approach, 3–5 key steps, and time and space complexity.
- They are stored structured (`{approach, steps, time, space}`), not as prose. That lets the file be
  validated and the page lay each part out.
- `seed_problems.ts` writes them into `editorial` as plain text under fixed headings (Approach /
  Key steps / Complexity), so the column stays readable text for any other consumer.
- `web/src/components/editorial-view.tsx` recognises those headings and renders cards, a numbered list
  and `O(...)` badges. Anything else falls back to plain text.
- Parsing complexity values needs balanced parentheses: a first version split on commas and broke
  `O(max(m, n))`. Checked against all 150 with the component's own parser, and in headless Chrome on
  the real problem page.

**Verified live:** `scripts/verify_phase7.py` 46/46, up from 37. The new checks cover:
- tags match `curation.py`, and the curated companies equal the backend's `COMPANIES` list;
- 3–5 tags per problem, no company on more than 2/3 of the catalogue, every company has at least 15;
- the database carries the curated tags;
- every problem's detail endpoint serves exactly the formatted editorial.

To prove the checks can fail, the data was corrupted on purpose: one editorial and one tag in the
database, and one problem's tags in the JSON. All 6 affected checks failed; the data was then restored
and re-seeded.

**Found while verifying:** the editorial check makes one request per problem, so a second run within
15 minutes hit `apiLimiter` (500 requests per window). The first version reported those 429s as
"content differs". It now reports non-200 responses separately, with a rate-limit hint. See F-23 for
why the limiter keys on IP here.

### D-043 — Phase 7 complete: 150 verified problems, company filter, and a broken streak query
**Shipped:** the catalogue is 150 problems (43 easy / 64 medium / 43 hard), all passing reference
solutions in python, c, cpp and java (600/600 cells, method in D-042). D-042's "119" was an interim
count. Company-filtered practice:
- `GET /api/problems?company=` filters on `companies[]`, case-insensitively, and combines with
  difficulty, topic, search and solved. An unknown company returns `[]`; over 64 characters
  returns 400. List rows now include `companies`.
- The problems page has a company dropdown with per-company counts, company chips on each card,
  and a note that tags are approximate.

**Verified live** by `scripts/verify_phase7.py` (37/37): every tag returns exactly the problems
tagged with it in `leetcode_problems.json` (compared against the source data, not the API itself),
plus combined filters and bad input. Stats, activity, analytics, leaderboard and the solved
filter all give correct numbers after real submissions to an original, a new and a design problem,
plus one failing submission.

**Found and fixed, pre-existing since `7a1a3db` (2026-04-01):** `GET /api/users/activity`
returned 500 for *every* user. The streak query's final `SELECT` aggregated `MAX(streak)` with no
`FROM streaks`, so Postgres rejected it. The dashboard's current streak and activity heatmap have
never loaded. Unit tests could not see it because the SQL only runs against a real database; the
Phase 7 exit criterion "streak and analytics queries unaffected" is what exercised it.

**Where the plan did not match reality:**
- The plan says 13 company tags; the data has 12, because F-11 had already merged Facebook into Meta.
- The plan lists an editorial per problem, but the seed script has never written the `editorial`
  column (migration 008). All 150 problems, old and new, have none (F-22).
- The generated company tags are far too broad: Amazon is on 149 of 150 problems, Microsoft 139,
  Google 125. The filter works, but for the largest tags it barely narrows anything (F-21).

**Going forward:** a code-runner container that dies mid-run makes every mutant look "killed"
(connection refused counts as a failure). Check that results came back before trusting a kill.

### D-042 — Every problem is verified in four languages, and the check is proven able to fail
**Finding (Phase 7):** no reference solutions existed anywhere, so none of the original 42
problems had ever been run end to end. Verifying them first, before adding any, found defects
that would each have failed users writing correct code.

**Decided — how a problem counts as verified:**
1. **A reference solution per language** in `backend/reference_solutions/<slug>/`, run by
   `scripts/verify_problems.py` through the real code-runner, the same path as a user's submission.
2. **Expected outputs come from an independent oracle**, not the reference solution: brute force,
   `itertools`, big integers, or O(n²) DP where the reference is greedy or O(n log n)
   (`scripts/problemgen/`). Otherwise a green cell only proves a solution agrees with itself.
3. **Mutation check per batch:** plausible wrong solutions must fail, and the *margin* matters,
   not just killed/survived. Five were caught by only 1–3 of 50 cases (values-only symmetric
   check, negative palindromes, non-strict LIS, word search reusing a cell, insert-interval
   merging one overlap); their generators were strengthened until those fail 8–24 cases.
4. A mutant that survives is evidence to investigate, not proof the tests are weak. A 32-bit hour
   total in koko-eating-bananas survived because it is **correct** for a binary search over
   [1, max(piles)]: the smallest probed speed keeps the total ≤ ~2h + n < 2³¹. The mutant was
   replaced, and a hint that overstated the overflow risk was reworded.

**Harness defects found and fixed** (`code-runner/src/harness-gen.ts`, `input-parser.ts`,
`index.ts`, `harnesses/python3.py`):
- The single-parameter input parser split on the first `=` anywhere, breaking inputs containing `"="`.
- C++ char-array parsing read closing quotes as opening ones (segfault on word-search-ii) and
  printing didn't escape `\` or `"`. Java had the same escape bug and printed `char[]` as a bare string.
- C++ and Java never printed a mutated `int[][]` for void methods (rotate-image).
- Java `_treeToJson` used `ArrayDeque.offer(null)` → NPE on every tree return.
- Java `List<...>` signatures vs the array-based harness → compile errors on 6 problems; fixed
  with a reflection invoker that converts per declared parameter type.
- C read `[]` as one empty row, had no `string`/`string[]` returns, never printed a void `char[]`.
- **Design problems never ran in C++, Java or C** — the harness printed `"[]"` without calling
  the user's class. Now real drivers in all three, with constructor arguments.
- The comparator sorted inner arrays unconditionally, so a wrong n-queens board passed; inner
  ordering is now opt-in (`unorderedInner`).
- C++/Java `ListNode`/`TreeNode` lacked LeetCode's constructors (`ListNode(val, next)`,
  `new ListNode()`), so idiomatic solutions failed to compile.
- code-runner used Express's 100kb JSON default. subsets needs ~150kb; Submit sends every case,
  so users saw a 502 "Code runner unavailable". fizz-buzz was already at ~99kb. Now 2mb.

**Data defects found and fixed** (`backend/leetcode_problems.json`, `starter_templates.json`):
minimum-window-substring's 50 expected strings were unquoted (never passable); word-search-ii had
14 wrong expectations; two-sum had 30 and top-k-frequent 29 cases with more than one valid answer;
the job-scheduling C template had the wrong signature.

**Going forward:** a problem is added only with all of the above. Catalogue is 119 problems
(43 easy / 64 medium / 12 hard), 476/476 cells passing. Narrows F-12.

## 2026-09-13

### D-041 — Web host port moved 3001 → 3002; backend CORS origin corrected
**Finding:** port 3001 is now also held on this machine (a host `node` process from another
project), so `interviewforge-web` failed to start with "address already in use".
**Decided:** InterviewForge's web binding moves to host **3002**. The other process is left
alone, as with D-031b. Container port is unchanged, so service-to-service traffic is unaffected.
**Also fixed, and pre-existing:** `backend/.env` had `FRONTEND_URL=http://localhost:3000`, which
is the CORS origin. It never matched the offset host port, so a browser on the real web port
would have been CORS-blocked calling the API. It now points at 3002 (local, gitignored file).

## 2026-09-10

### D-039 — Resume isolation is three layers, and deletion drops the namespace
**Shipped Phase 5:** resume upload → parse → per-user vector namespace → blended
retrieval → grounded question generation.

**Isolation is defended three independent ways**, because the failure mode is one
candidate's resume surfacing in another's interview -- a data breach, not a wrong answer:
1. **Physical namespace.** Each user's chunks live in their own Chroma collection,
   `resume_<sha256(user_id)[:32]>`. A query against one collection cannot return another
   user's chunk however wrong the filter is. The id is hashed because collection names are
   visible in admin tooling.
2. **Metadata filter.** Every chunk still carries `user_id` and every query still passes
   `where={"user_id": {"$eq": ...}}` -- redundant on purpose, since this is the layer that
   catches a namespacing bug.
3. **Egress check.** Every hit is verified against the requesting user before return; a
   mismatch is dropped, logged and counted in `ISOLATION_VIOLATIONS`, surfaced at
   `GET /metrics/llm`. Fails closed and is observable.
Each layer is mutation-tested separately: collapsing the namespace fails 7 tests, removing
the `where` filter fails 1, disabling the egress check fails 1. A suite that only exercises
all three together could not tell you two of them had stopped working.

**Deletion drops the collection rather than emptying it.** An empty collection still named
after the user discloses that they once had a resume. `DELETE` re-reads after purging and
500s if anything remains, so "deleted" is verified rather than claimed.

**A separate `resume_grounded_question_chain`, not a flag on the existing one.**
`structured_question_chain` is covered by the Phase 1 prompt snapshots and is what the
retrieval evaluation measures; editing its prompt for a feature only some sessions use
would invalidate both. The new chain emits `groundedIn` -- the resume detail used, copied
verbatim -- which is what makes "references real resume content" checkable rather than
eyeballed. Company and resume context stay in **separate labelled prompt blocks**: merged,
the model attributes the company's engineering blog to the candidate.
**Grounding follows the retrieved chunks, not the request flag.** A user who asks for
grounding but has no resume gets the ordinary chain, never a prompt instructed to cite a
resume it cannot see.

### D-040 — Three defects the unit tests could not see, found by running it for real
All three were found by `scripts/verify_resume_isolation.py` against the live stack, and
all three had green unit tests over the same code.

**1. A rejected upload destroyed the resume the user already had.** The first ordering was
upsert-the-row → ingest → roll back on failure, and the rollback deleted the row *and*
purged the namespace. So uploading a scanned PDF wiped a perfectly good existing resume.
Now nothing is mutated until ingestion succeeds: the row id is reused when one exists (so
it stays stable across re-uploads) and the insert happens only after the AI service returns.
**A rejected upload is now a no-op.**

**2. A provider outage mid-re-upload lost the old resume.** `ResumeStore.ingest` purged
before embedding, so the step that actually fails -- reaching the embedding provider --
happened after the old data was gone. **Embedding now happens first**; the namespace is
only replaced once there is something to replace it with. The destructive rollback in the
ai-service handler was removed for the same reason.

**3. Reading created what it was asked about, and deletion resurrected itself.**
Read paths used `get_or_create_collection`, so merely asking whether a user had a resume
materialised an empty collection named after them -- and the `DELETE` handler's verifying
read-back **re-created the collection it had just dropped**. Deletion reported success
while the namespace survived. Read paths now use a non-creating lookup that returns `None`.
Caught only because the end-to-end run audits Chroma's collection list directly; the fake
modelled `get_or_create` for both paths, so the unit tests were structurally blind to it.
The fake now models the two lookups distinctly.

**Verified against the live stack: 34/34 checks pass** -- two users ingested with one
namespace each, neither able to retrieve the other's chunks (asserted by content markers in
both directions), zero isolation violations, deletion purging every vector *confirmed by
direct Chroma query*, user B untouched, all five malformed-PDF classes returning actionable
4xx rather than a crash, and a generated question quoting the candidate's real resume
("HIPAA-compliant patient messaging app... offline-first sync", `groundedIn` populated).

**Not done:** there is no web UI for upload or deletion -- the feature is exercised through
the API and the verification script. The exit criteria are isolation and deletion, not a
clickable demo, so this is recorded rather than rushed.

### D-038 — The Phase 4 live path was never wired in, and its gate was calibrated for the wrong metric
**Found while starting Phase 5:** `retrieve_with_live_fallback` — the read-through
write-back cache that is Phase 4's headline mechanism (D-009) — was referenced **only by its
own tests**. `app/api/interview.py` called plain `retrieve_company_context`, so in the running
system the confidence gate never ran, no live fetch ever fired, and nothing was ever written
back. Phase 4's exit criterion "hybrid path verified in both directions" was met by unit tests
calling the function directly, which is exactly the class of check that cannot see this.
**Fixed:** `next-question` now calls the hybrid path, and forwards `user_id` and `session_id`
so the per-user and per-session fetch caps are actually enforceable (they were unreachable
before, since nothing supplied the ids). The backend mints the session UUID up front rather
than letting the database default it — the question is generated before the row is inserted,
so without a client-minted id there is no session key to bound spend with. Generating first
and inserting after is kept deliberately: a failed generation leaves no orphan session.

**Then the gate turned out to be miscalibrated, which the wiring exposed immediately.**
Measured across all 40 company/stage pairs, only **3 of 40** passed the confidence check — so
wiring the path in as-found would have sent ~93% of questions down the expensive live path.
That is the "too eager" failure mode `confidence.py`'s own docstring warns about.
**Root cause is a metric mismatch, not a bad threshold.** The collection uses Chroma's default
`l2` space, and on unit-normalised embeddings that returns *squared* euclidean distance, which
is exactly `2 * (1 - cosine_similarity)` — verified against hand-computed dot products
(`chroma_d=0.5796` vs `2*(1-0.7102)=0.5796`), not assumed. The thresholds were written for a
`[0, 2]` cosine-distance scale, so **every one was a factor of two too strict**.
**Recalibrated against the corpus rather than doubled by arithmetic.**
`app/eval/calibrate_confidence.py` sweeps the grid using a non-circular label — the 4
hand-seeded companies must not fetch, the 6 thin Phase 4 starters should — and optimises
perfect recall on covered pairs first, since a needless fetch costs money, latency *and*
unvetted corpus content. Operating point: `MAX_TOP_DISTANCE 0.62 → 0.78`,
`MAX_GOOD_DISTANCE 0.75 → 0.85`, `MIN_GOOD_HITS 2 → 1`.
**Result: 16/16 well-covered pairs now pass (zero needless fetches) and 24/24 thin pairs
trigger the live path** — 18 on distance, 6 because the company+stage filter matched nothing
and the corpus-wide fallback returned other companies' chunks (`company_matched=False`).
Perfect separation, and each half has an explained mechanism.
**`MIN_GOOD_HITS` dropped to 1 on evidence:** the company+stage filter often returns only 2–3
hits from a 721-chunk corpus, so demanding two usable ones cut covered-pair recall to 56–69%.
`test_single_good_hit_is_not_enough` encoded the old value and was rewritten to exercise the
floor mechanism with the number monkeypatched, so the tuned value lives in exactly one place.
**Regression-proofed at the level the bug lived at.** The new tests drive the HTTP endpoint,
because a unit test that calls the function directly can never answer "is this connected to
anything". Confirmed by mutation: reverting `next-question` to plain retrieval fails exactly
3 of them, and restoring it passes all 6.
**Not fixed, and worth stating:** live *discovery* currently returns nothing — the Gemini free
tier is returning 429 RESOURCE_EXHAUSTED for search-grounded calls (consistent with D-037's
capacity finding). The path degrades safely (`"discovery returned no candidates"`, no
exception, interview unaffected), but write-back cannot be demonstrated end to end until
quota is available. The gate and the wiring are verifiable today; the fetch half is not.

## 2026-09-09

### D-034 — Per-user LLM rate limits (closes F-04)
**Decided:** a second, much tighter limiter (`llmLimiter`, 40 req/15min) applied only to the
routes that reach a provider — interview create/answer/report, speech, system-design
analysis, code review, recommendations — on top of the existing global 500/15min.
**Why two limits:** 500 requests in a window is generous for reading problems and ruinous
for code review. Before this, one user could exhaust the entire provider quota for
everyone, on the owner's own API key.
**Keyed on user, not IP.** An IP bucket is the wrong unit: everyone behind one NAT shares
it, while one user on mobile gets a fresh bucket per reconnect. Anonymous requests fall
back to `ipKeyGenerator`, not raw `req.ip`, because raw IPv6 handling would give every
address in a /64 its own bucket — free to bypass.

### D-035 — Correlation IDs across services
**Decided:** every request gets an `x-request-id` (reusing an inbound one when present),
stored per-request and propagated on outbound calls to ai-service, which adopts it into a
ContextVar so it reaches every chain without threading through signatures.
**Why:** one user action fans out across four services. Without a shared id their logs
cannot be joined, and debugging "the interview failed" means guessing which of three
ai-service log lines belongs to the request.
**Inbound ids are length-bounded** — a client-supplied header ends up in logs and in
downstream requests.

### D-036 — LLM cost and latency accounting, and the path it initially missed
**Added:** `app/core/observability.py` records model, provider, chain, duration, token
estimates and cost per call, exposed at `GET /metrics/llm`. `chain_name` defaults to the
factory's `__name__`, so every existing call site got per-chain attribution without being
touched.
**Bug caught by using it:** the first version reported `calls: 0` during a real evaluation
run. The reranker calls `_get_llm()` directly rather than through `invoke_with_fallback`
(it needs its own timeout and must never fail the request), so the single highest-volume
LLM path was invisible to cost accounting. Now instrumented explicitly.
**Measured:** question generation ≈ **$0.000071/call**; reranking ≈ **$0.000194/call** —
2.7x more, because it ships 20 candidate excerpts per request. Token counts are estimated
from character length (~4 chars/token) since LangChain does not surface usage metadata
uniformly; this is for order-of-magnitude cost, not billing.

### D-037 — Gemini model upgrade evaluated and declined, for a capacity reason
**Question:** should the primary model move from `gemini-3.1-flash-lite-preview` to a
newer one? (`gemini-3.6-flash` was suggested; `3.7` and `3.8` also exist.)
**Measured** with the retrieval harness, provider pinned to Gemini so a 429 could not
silently fail over to GPT-4o-mini and be labelled as a Gemini result:

| model | nDCG | MRR | 429s |
|---|---|---|---|
| `gemini-3.1-flash-lite-preview` | 0.8988 | 0.9167 | none |
| `gemini-3.8-flash` | 0.8860 | 0.9008 | ~20 retries |

**Conclusion: stay on the lite model, but not because it scored higher.** The −0.0128 delta
is inside the ±0.024 noise band, so on quality the two are indistinguishable — and the
3.8-flash run is not even a clean measurement, since rate-limited reranker calls hit the 5s
timeout and fell back to first-stage ranking. Its *lower* wall time is the tell.
**The decisive finding is capacity, not quality.** On the free tier the newer flash models
report `limit: 20` (sometimes 5) requests/minute, while the reranker alone issues ~20 calls
per evaluation. The lite model sustains that rate; the newer ones cannot.
**Revisit if** the project moves to a paid tier, where the RPM ceiling disappears and the
comparison becomes a fair quality question again.

## 2026-09-08

### D-032 — Sandbox hardened; ReadonlyRootfs deliberately excluded (closes F-03)
**Applied:** containers run as the image's unprivileged `runner` user (the previous
`User: "root"` override made every other restriction moot), plus `CapDrop: ["ALL"]`,
`SecurityOpt: ["no-new-privileges"]`, `PidsLimit: 128`, `NanoCpus: 1e9`, and a
size-bounded tmpfs at `/tmp`.
**`ReadonlyRootfs` is NOT set, and that is a decision rather than an oversight.** Docker's
archive API refuses to write into a container whose rootfs is read-only — both before start
and, tested, after it — so user code cannot be injected at all. The alternatives are env
vars (bounded by `ARG_MAX`) or an exec with attached stdin, and neither earns its
complexity here: the container is ephemeral, unprivileged and network-disabled, so a write
to its filesystem is discarded seconds later. The tmpfs is what actually bounds disk usage.
**Trap found the hard way:** Docker mounts tmpfs `noexec` by default. C and C++ compiled
fine and then failed with `/tmp/sol: Permission denied` at run time — a change that looks
like a hardening win right until half the languages stop working. `exec` is now explicit
and asserted in a test.
**Verified adversarially, with before/after proof:** writing to `/etc/passwd` **succeeded**
under the old root config and is blocked under the new one; `PidsLimit` cut forking at
exactly 127 children; networking is unreachable. All four languages still pass.
**Regression-proofed:** the container config is extracted into `buildContainerConfig()` and
asserted by tests naming the attack each flag prevents — these restrictions are invisible to
functional tests, so without them, silently dropping a flag would pass CI. Confirmed by
mutation: re-adding `User: "root"` and switching the tmpfs to `noexec` each fail exactly one
test.

### D-033 — memoryKb is sampled and approximate, not exact (closes F-05)
**Decided:** peak memory is sampled by polling container stats during execution and keeping
the maximum, with page cache subtracted the way `docker stats` does it.
**Why approximate:** cgroup v2 does not expose `memory_stats.max_usage` through the Docker
API, so a true high-water mark is not obtainable — only instantaneous `usage`. A spike
shorter than the sample interval can be missed, and runs shorter than roughly one interval
report nothing at all rather than a wrong number.
**Measured:** a 60 MB allocation reports 71.7 MB (the balance is interpreter overhead); a
93 ms run reports nothing, which is the documented limitation rather than a bug.
**No backend change needed:** `submission.routes.ts` already persisted
`runResult.memoryKb`; the column was null only because code-runner never sent it.

### D-031 — F-14 closed: web lint fixed properly and made blocking
**Decided:** the four `react-hooks` errors are fixed at the source, not suppressed, and CI
lint is now **blocking** rather than `continue-on-error`.
**How each was fixed:**
- `theme-provider.tsx` — the stored theme is external state, so it is read with
  `useSyncExternalStore` instead of copied into React state in a mount effect. Removes a
  cascading render (and the theme flash) on every page load, and adds cross-tab sync.
  `mounted` uses the same mechanism (`() => true` client, `() => false` server).
- `problems/[id]` — the reset-on-prop-change effect was deleted. The call site already had
  `key={problem.id}`, which is React's documented way to reset state on prop change, so the
  effect was redundant.
- `paths/[slug]` — `setNotFound(false)` moved out of the synchronous effect body into the
  promise callbacks.
- `dashboard` — `Date.now()` during render replaced with a `useNow()` hook built on
  `useSyncExternalStore`, bucketed to the minute so the snapshot is stable within a render.
  Fixing that surfaced a second, previously masked error in the same file
  (`setRecsLoading(true)` in the mount effect), fixed by initialising the state to `true`.
- `avatar.tsx` — the `<img>` warning is disabled with a reason rather than "fixed":
  avatars are stored as **base64 data URIs**, which `next/image` cannot optimise, and
  configuring `remotePatterns` for user-supplied URLs would turn the server into an open
  image proxy. A plain `<img>` is the correct element.
**Verified at runtime, not just compiled:** the app was started and the login, home,
register and problems routes all return 200 with no hydration errors.

### D-031b — Host ports offset to coexist with another local project
**Finding:** this machine runs a separate RA project (`g2aging`) on ports 3000, 8000 and
5432. `interviewforge-web` had been silently failing to start on the 3000 conflict.
**Caught by accident, worth recording:** the readiness check polled
`http://localhost:3000` and got a 200 — from the *other project's* web container — so it
reported success while our container was not running at all. A readiness probe that does
not assert *which* application answered is not a readiness probe.
**Decided:** InterviewForge's host bindings are offset — web **3001**, ai-service **8010**,
postgres **5433**. The other project's ports are left exactly as they are; it is not ours
to move. Container ports are unchanged, so service-to-service traffic is unaffected.

### D-030 — Merged to main; the work is now the default branch
**Decided:** `feat/platform-v2` merged to `main` via PR #1 (merge commit `f36b675`), with a
**merge commit rather than a squash**.
**Why the merge commit:** the nine commit messages carry the reasoning for each phase.
Squashing would collapse them into one line and discard the most useful part of the history.
**Why this mattered enough to prioritise over Phase 5:** `main` was 8 commits behind and its
HEAD was the iOS commit, so anyone opening the public repo saw the pre-everything version —
4 companies, no evaluation, no retrieval work. Five phases of engineering existed only on a
side branch. Making finished work visible beat adding more invisible work.
**Also landed:** README rewritten to lead with the measured result (nDCG 0.771 → 0.901) and
to state plainly that two techniques were measured and reverted; CI actions bumped off the
deprecated Node 20 runners; the plan's progress table corrected — the SHAs recorded there
had been captured *before* `git commit --amend` and pointed at orphaned pre-amend objects.
**CI verified green** on all four jobs after the merge push.

## 2026-09-05

### D-025 — Reranking is an LLM call, not a cross-encoder, because of the prod memory cap
**Decided:** second-stage reranking is implemented as a single LLM call over the candidate
set, not a local cross-encoder.
**Why:** `docker-compose.prod.yml` caps ai-service at `mem_limit: 300m`. sentence-transformers
pulls torch plus a resident model far past that ceiling, so a local cross-encoder is
architecturally incompatible with the current production sizing. The LLM path adds no
dependency and no resident memory, and reuses the existing provider fallback.
**Trade-off recorded, not hidden:** a cross-encoder would be faster per query and free at
inference time. `strategy="cross_encoder"` is the slot to fill if the memory ceiling is
ever raised.
**Biggest single lever in the phase:** nDCG 0.8321 → 0.9465 uncapped.

### D-026 — The reranker is capped at 5s, and the first attempt at capping it made things worse
**Finding:** uncapped reranking had p50 905ms but a **10.1s worst case**, which would stall
an interview mid-question.
**Bug worth remembering:** the first timeout implementation wrapped the call in
`with ThreadPoolExecutor(...)`. `__exit__` calls `shutdown(wait=True)`, so every timed-out
call was then waited on anyway — measured p50 976ms but max **20.7s**, i.e. the "fix" made
the tail twice as bad. Corrected with a module-level pool that is never awaited, so the
future is genuinely abandoned. There is a regression test asserting elapsed < 2s when the
underlying call sleeps 5s.
**Timeout chosen: 5s.** Quality is monotonic in the timeout (3s → 0.8959, 5s → 0.9028,
8s → 0.9208, none → 0.9465), but 8s beats 5s by 0.018, inside the ±0.024 noise band — so
three extra seconds of worst case buys nothing measurable.

### D-027 — Stacking retrieval techniques is not additive; route instead
**Finding:** `hybrid + rerank` (nDCG 0.9232) scored **lower** than rerank alone (0.9465),
with identical precision and hit_rate — the two find the same documents and differ only in
ordering. They are substitutes: both fix first-stage ranking errors, and applying RRF first
perturbs the candidate order the reranker then works from.
**Second occurrence of this pattern** — contextual retrieval and structural chunking were
substitutes in Phase 2 (D-020). **Stacking individually-good retrieval techniques must
always be measured, never assumed.**
**Decided:** ship per-stage routing instead of a global stack. Behavioural and system design
route to the reranker (discursive, semantic); coding and core CS route to hybrid+BM25
(named algorithms, precise terminology like RDMA or false sharing). Unknown stages fall
back to the reranker.
**Result:** nDCG 0.9009 vs 0.9028 for reranking everywhere — equal within noise — at
**6.6x lower p50 latency** (268ms vs 1762ms), because half the questions never pay for an
LLM call.

### D-028 — MMR reverted: the harness cannot measure what it is for
**Decided:** MMR stays implemented but off (`MMR_ENABLED=false`). Measured −0.013 nDCG:
inside the noise band, but consistently negative.
**Why it cannot be judged here:** MMR deliberately trades relevance for diversity, and every
metric in the harness rewards relevance only. A technique that demotes a
relevant-but-redundant chunk can only score worse on these instruments. Judging it needs a
redundancy metric — how much do the k returned chunks overlap — which does not exist yet.
**Pattern worth noting:** this is the third technique across Phases 2 and 3 that ranking
metrics structurally cannot see (small-to-big, MMR, and partly routing). A harness measures
one thing; reaching for it to score something it cannot see returns a confident number that
is easy to misread as a result.

### D-029 — Noise band widened to ±0.024 after observing restart-induced variance
**Finding:** the post-Phase-2 index measured nDCG 0.8083 immediately after its rebuild and
0.8321 after a later container restart — same content, same 721 chunks. Evaluation against
a fixed index remains bit-identical (verified four times, including across a Chroma
restart); it is index *construction and reload* that varies.
**Consequence:** the noise band from D-022 is widened from ±0.02 to **±0.024**, and Phase 3
used the stable 0.8321 as its reference. Phase 2's conclusion is unaffected — the character
baseline was 0.7712, below every structural draw.

### D-024 — Postgres host port moved to 5433
**Decided:** `docker-compose.yml` binds Postgres to host **5433**, not 5432.
**Why:** another project on the same machine holds 5432 and cannot release it, so the
container failed to start with "port is already allocated".
**Why it is safe:** the host binding exists only for tools run from the host (psql, GUI
clients). Every service reaches Postgres over the compose network as `postgres:5432`, so
`backend/.env` and `docker-compose.prod.yml` are unchanged — prod does not publish the
port at all, since it uses RDS.
**Connect from the host with** `psql -h localhost -p 5433 -U postgres -d interviewforge`.
Commands in this repo use `docker compose exec postgres psql ...`, which is unaffected.

### D-020 — Structural chunking kept; contextual retrieval reverted as a net loss
**Kept — structural chunking.** Split on markdown headings, then paragraphs, falling back
to character splitting only inside an oversized section, merging sub-floor sections into
their neighbour. Improved every metric (nDCG 0.771 → 0.826, hit_rate 0.833 → 0.905).
It matters now and would not have before Phase 4: the seed corpus was 34 single-idea
documents where character splitting was harmless; ingested articles are 10-30k characters
spanning several topics.
**Reverted — contextual retrieval.** Prepending an LLM-written situating sentence per
chunk made retrieval *worse* on every metric (nDCG -0.061, hit_rate -0.071,
precision_norm -0.083), well outside the noise band.
**Why it lost, which is the interesting part:** it is partly a substitute for structural
chunking, not a complement. Contextual retrieval exists to restore context that chunking
destroyed — but structural chunking already keeps each section with its heading, so the
situating information is mostly present. The generated sentence then adds near-boilerplate
phrasing that dilutes distinctive terms and makes sibling chunks from one document look
*more* alike. Published wins for the technique are measured against naive fixed-size
chunking, which is the baseline it repairs.
**Kept behind `CONTEXTUAL_RETRIEVAL=false`** rather than deleted — worth re-testing if the
corpus ever contains long unstructured documents without headings.

### D-021 — Small-to-big cannot be scored by the retrieval harness, so it was scored differently
**Finding:** small-to-big changes the text handed to the LLM, not the ranking. Measured
delta on every retrieval metric was exactly 0.0000, as predicted before running it.
**Decided:** measured with an LLM-judged context-sufficiency rubric instead. Window 1
scored 4.50 vs 3.38 at window 0, at 2.06x context. **Window 2 scored *lower* (4.00) on 28%
more text** — context dilution, not a monotonic win. Window 1 shipped.
**Caveat recorded:** sample of 8 queries, single judge pass; direction is clear, magnitude
is not tightly bounded.
**General lesson:** a harness measures one thing. Reaching for it to score a technique it
structurally cannot see produces a confident zero, which is easy to misread as "no effect"
rather than "wrong instrument".

### D-022 — Index rebuilds are nondeterministic; evaluation is not
**Finding:** repeated eval runs against one index are bit-identical (three runs, all nDCG
0.8083). Rebuilding the index from the *same* cached documents is not: two structural
rebuilds scored 0.8263 and 0.8083, an 0.018 spread, from nondeterminism in Chroma's HNSW
construction.
**Consequence:** a single-rebuild difference below roughly ±0.02 is not evidence. Both
Phase 2 conclusions sit outside that band, but the structural gain is nearer to it than
the headline numbers suggest. Future phases that rebuild the index should either average
several rebuilds or restrict claims to effects larger than the noise floor.

### D-023 — A corpus cache makes chunking comparisons honest
**Decided:** `app/ingest/reindex.py` snapshots the full extracted text of every ingested
document to disk, and rebuilds Chroma from that cache.
**Why:** comparing chunking strategies requires re-chunking *identical* source documents.
Chroma stores chunks, not originals, and re-fetching from feeds returns a different article
set, which would silently turn a chunking comparison into a corpus comparison.
**Detail worth keeping:** 6 of 50 documents could no longer be re-fetched (Medium rejects
the canonicalised URL for some articles), and 3 of those are referenced by golden queries.
Rather than let them vanish and measure corpus loss as if it were a chunking effect, they
are reconstructed from their stored chunks by detecting and removing the overlap region.

## 2026-09-04

### D-015 — Corpus size does not create benchmark difficulty; topical overlap does
**Finding:** batch-ingesting 13 engineering blogs took the corpus from 36 to 609 chunks
(17x) and the metrics barely moved — nDCG 0.987 → 0.975. Adding **12 golden queries whose
answers live in the ingested content** moved them properly: nDCG 0.813, MRR 0.829,
hit_rate 0.857.
**Why:** the new content was topically orthogonal to the existing golden queries, so it
never competed with the labelled answers. Difficulty comes from near-collisions — AWS and
Microsoft both publishing on MCP servers, Airbnb and Dropbox both on GenAI evaluation,
Kleppmann with two formal-verification pieces — not from row count.
**Consequence:** `docs/eval/phase4-baseline.md` supersedes `baseline.md` and is what
Phases 2 and 3 are measured against. There is now real headroom: 14% of queries miss
entirely (hybrid/BM25 has recall to recover) and MRR 0.829 means the right document is
often retrieved but mis-ranked (reranking has something to fix).

### D-016 — Embeddings moved to OpenAI for a throughput reason, not a quality one
**Decided:** `EMBEDDING_PROVIDER=openai` (`text-embedding-3-small`, 1536-dim).
**Why:** Gemini's `embed_content` accepts one text per call and the free tier allows 100
requests/minute, so ingesting a few hundred chunks is impossible without heavy throttling —
it failed with 429 partway through the first real batch run. OpenAI accepts up to 128
inputs per request. This is an operational constraint, not a benchmark claim: on quality
`gemini-embedding-001` is the stronger model, but it cannot be used for bulk ingestion on
this tier.
**Also rewrote `EmbeddingService`** to close F-16: batching for OpenAI, retry with backoff
honouring the server's `retry in Ns` hint for Gemini, and whole-call provider fallback.
Fallback is per-call, never per-batch, because vectors from two providers have different
dimensionality and must not share a collection.
**Cost of the switch:** a full re-index. Done while the corpus was still ~100 chunks;
deferring it would have made it far more expensive.

### D-017 — Document identity is the canonical URL, not the fetched URL
**Finding:** re-running batch ingestion grew the corpus instead of being idempotent.
Medium appends a random `?gi=` token on every redirect, so the same article resolved to a
different URL each fetch, hashed to a different source id, and was stored again. Two
Netflix articles were duplicated this way.
**Decided:** source ids derive from a canonical URL — tracking parameters (`gi`, `source`,
`utm_*`, `fbclid`, …) stripped, fragment dropped, host lower-cased, trailing slash
normalised. Ingestion also skips URLs whose source id is already stored, with `--force` to
re-ingest deliberately.
**Verified:** four consecutive batch runs; runs 3 and 4 both reported
`already_have=4, pages=0` with the chunk count frozen at 680. The growth seen on run 2 was
a transient fetch failure converging, not a logic defect.
**Note:** SimHash near-duplicate detection did not catch this because the index is
per-run; these duplicates arrived in *different* runs.

### D-018 — Company expansion to 10, and the backend list is now a cross-service contract
**Decided:** added Microsoft, Uber, Bloomberg, Adobe, LinkedIn and Airbnb profiles.
Microsoft first because it already had 38 tagged problems and no interview profile (F-13).
**Cross-service risk found:** `backend/src/services/interview-state.service.ts` hard-codes
its own `COMPANIES` list. A company accepted by the backend but missing a profile in
`company_profiles.py` produces a 500 at question-generation time. The lists are now synced
and a test asserts the length, but this is exactly the drift F-09 describes and the real
fix is the generated contract.
**F-11 closed:** the Facebook/Meta duplicate tag was fixed in `leetcode_problems.json` and
in the live database (3 problems; Meta now 15).

### D-019 — Source tiering is by domain, which cannot split free from paid content
**Decided:** three tiers. Tier 1 (company engineering blogs, openly licensed material) and
Tier 2 (individual engineering blogs) are ingested with attribution and `robots.txt`
respected. Tier 3 — LeetCode, NeetCode, Striver/takeUforward, YouTube — is **never
ingested** and is used only as curriculum taxonomy (which topics matter, in what order),
which is factual structure rather than their prose.
**Conflict a test caught:** `takeuforward.org` was initially in both Tier 2 (free articles)
and Tier 3 (paid course). Since `is_allowed` checks the blocklist first, the Tier 2 entry
was dead code. Domain-level tiering cannot separate free from paid content on a shared
domain, so the whole domain is Tier 3.
**Uber and LinkedIn** no longer publish working public feeds (both 404). They stay on the
allowlist so the live path can use them; they contribute nothing to batch ingestion.

### D-012 — Benchmark is saturated; Phase 4 must move before Phases 2 and 3
**Finding:** the Phase 1 baseline scores hit_rate 1.000, MRR 1.000, nDCG 0.987 and
normalised precision 0.983 — with *and* without the metadata filter. Retrieval sits at
~98% of the achievable ceiling.
**Why:** 34 documents across 16 well-separated company × stage topics means nearly every
query has one obviously-correct document and no competitors. Dense embeddings win
trivially. The benchmark measures the corpus, not the retriever.
**Consequence:** Phases 2 (index-side) and 3 (query-side) **cannot show measurable
improvement** here. ~1.3% nDCG headroom is below the noise floor. Reranking, hybrid
search and semantic chunking all target failure modes this corpus does not exhibit.
**Decided:** reorder — run **Phase 4 (corpus expansion + hybrid ingestion) before
Phases 2 and 3**, then re-baseline on the larger corpus and only then measure retrieval
techniques. This reverses the sequencing constraint in D-009, which assumed the corpus was
adequate and only worried about company changes shifting the baseline. The deeper problem
is that a 34-document corpus cannot support retrieval benchmarking at all.
**Kept:** the index-side/query-side split from D-009 still holds; only the order relative
to Phase 4 changes.

### D-013 — Embedding provider switched to Gemini; OpenAI model config was stale
**Finding:** `text-embedding-004` (the configured Gemini default) returns 404 — retired.
The OpenAI key in `ai-service/.env` was also returning 401 at the time.
**Decided:** default `EMBEDDING_PROVIDER` is now `gemini` and `GEMINI_EMBEDDING_MODEL` is
`gemini-embedding-001` (3072-dim, verified working). The Chroma collection was dropped and
rebuilt, because changing embedding model changes vector dimensionality and a collection
cannot hold both.
**Note:** the OpenAI key was later replaced and now works for both embeddings and chat, so
provider fallback is functional again. Embeddings stay on Gemini — flipping back would
require another full re-index for no measured benefit.
**Operational gotcha recorded:** `docker compose restart` does **not** reload `env_file`;
only `up -d --force-recreate` does. Cost ~20 minutes of false diagnosis.

### D-014 — Judge calibration is asserted as ordering, not absolute scores
**Decided:** the monotonicity check asserts weak < mediocre < strong for the same question,
plus a minimum weak-to-strong spread of 3 points. It does not assert that a strong answer
scores 8.
**Why:** absolute scores drift with prompt and model changes and would make the test
brittle for no benefit. The ordinal claim is the one that must hold — if it breaks, the
scoring is not measuring quality.
**Found a real fixture bug on the first run:** the judge scored the "weak" and "mediocre"
Amazon behavioural answers identically (3 and 3). On inspection the judge was right and the
fixture was wrong — the mediocre answer had the candidate handing the problem to the owning
team, which fails the *ownership* competency being tested, so it was not mid-tier at all.
Rewritten; now 3 / 6 / 9.
**CI:** live runs record responses to `app/eval/fixtures/monotonicity.json`; CI replays them,
so the ordering assertion runs on every push with no API spend.

## 2026-09-03

### D-011 — Phase 0 complete: 143 tests across three services
**Decided:** Vitest for `backend/` and `code-runner/`, pytest for `ai-service/`, and a
GitHub Actions matrix running lint → test → build on every push.
**Why these targets:** the first tests went to pure-logic, high-consequence code —
`compareOutputs` (decides whether every submission passes), the interview stage machine,
UUID validation (the input-validation boundary), and password/JWT handling. No route
handler tests yet: those need a database and belong with the repository layer refactor.
**Verified by mutation, not by passing:** each suite was proven to *fail* when the code
under it was deliberately broken — float tolerance 1e-4 → 1e-12 caught by code-runner,
the one-follow-up-per-stage rule caught by backend, and the RAG unfiltered-retry fallback
caught by ai-service. A test that cannot fail is not a test.
**Two real defects found and fixed:** test files were compiling into `backend/dist` and
`code-runner/dist`, which would have shipped test code (and a `vitest` import) into
production builds. `tsconfig.json` now excludes them.
**Kept prod lean:** pytest went into a new `requirements-dev.txt` used only by the dev
Dockerfile; `Dockerfile.prod` still installs `requirements.txt` alone.
**Honest gap:** `web/` lint is `continue-on-error` because of 4 pre-existing react-hooks
errors (F-14). Refactoring working UI did not belong in the commit that establishes CI,
but the failures are visible in CI output rather than suppressed.


### D-010 — Problem of the Day deferred
**Decided:** POTD removed from Phase 7. Phase 7 is now problem-set expansion (42 → ~150)
plus company-filtered practice only.
**Why:** A daily rotation isn't worth much over 42 problems, and the expansion is the
prerequisite anyway. Parked in the plan's backlog rather than dropped — it's cheap (S) and
the streak logic it would hook into already exists.

### D-009 — Phase 3 scoped as hybrid retrieval (option C), companies merged in
**Decided:** Live corpus work uses **batch + confidence-triggered live fallback with
write-back to Chroma** — a read-through cache over the vector store. Not pure batch, not
pure per-query web search. Company expansion (4 → ~10) merges into the same phase.
**Why:** Pure batch is fast and cheap but only covers what we guessed users would ask.
Pure live search is 5–15s per question, costs money on every request, and returns
uncurated junk. The hybrid pays the latency once per genuine gap and serves everyone after
from the vector store, so the corpus grows around real demand.
**Why companies merge in:** new companies start with no corpus. Rather than hand-writing
guides for each, their first interviews trigger the low-confidence path and the corpus
builds itself. The fallback *is* the onboarding mechanism.
**Guardrails required:** fetch timeout, domain allowlist, per-user daily live-fetch cap.
Without these the fallback can run away with the API budget.
**Also decided:** retrieval work split into index-side (Phase 2: chunking, small-to-big,
contextual retrieval — each requires a full re-embed) and query-side (Phase 3: reranking,
hybrid+RRF, MMR, routing — cheap to try and revert). Mixing them makes it impossible to
attribute a metric change to its cause.
**Sequencing constraint:** Phase 1's baseline is measured on the current 4 companies.
Phases 2 and 3 must be measured against it *before* Phase 4 changes the corpus, or their
deltas are meaningless. Phase 4 re-baselines.

### D-008 — Phased execution with mandatory iteration loops and pauses
**Decided:** Work proceeds via `docs/EXECUTION_PLAN.md`: six phases, each with a stated
goal and exit criteria, a **minimum of three iterations** (build → verify → refine), a
**commit at the end of each phase**, and a **hard pause for approval** before the next
phase starts. Two full-system verification rounds follow all phases.
**Why:** The failure mode for a plan this size is drifting into half-finished work across
many fronts. Exit criteria (not iteration counts) gate each phase, so "done" is defined
before work starts. The pauses keep scope decisions with the user rather than accruing
silently.
**Conventions adopted:** conventional-commit prefixes matching existing history; every
commit has a title *and* a body explaining why and what was verified; commits are
co-authored by Claude; all work lands on `feat/platform-v2` and merges to `main` only
after final verification.
**Constraint recorded:** `ai-service/.env` holds live API keys and there is no free AWS
tier anymore, so LLM calls cost real money. Unit tests must never call a live model —
only the explicit eval entry point does, against a deliberately small golden set.
**Environment note:** the Docker daemon is not currently running, and system Python is
3.9.6 without langchain/chromadb. Phases 1, 3, and 5 cannot be verified without Docker
started; ai-service tests run in-container, not against system Python.

### D-007 — iOS app removed (supersedes D-003)
**Decided:** `ios/` deleted from the working tree; all iOS references stripped from
`README.md` and `CLAUDE.md`. The web app is now the only client.
**Why:** D-003 argued for keeping it on the grounds that an extra client costs nothing.
That reasoning was incomplete. The app has no realistic audience — nobody is going to
install a simulator build to evaluate this project — and maintaining it means reopening
Xcode to verify it still compiles against current toolchains. An unverifiable component
is worse than an absent one: the moment an interviewer asks "can I see it?", a build
failure is a much bigger negative than never having claimed it.
**Not destroyed:** the full app is preserved in git history at commits `e24baf6` and
`b19f09d`. Restoring is `git checkout b19f09d -- ios`.
**Side effect worth noting:** F-09 (web and iOS hand-mirroring backend types with no
shared contract) is now moot as a bug source, but the OpenAPI contract item stays on the
roadmap on its own merits — a generated TS client for `web/` still kills drift between
Express, FastAPI, and the frontend.

### D-006 — Documentation consolidated under `docs/`
**Decided:** All documentation moves to `docs/`, except `README.md` and `CLAUDE.md`,
which stay at the repo root.
**Why:** Root was accumulating loose markdown. But `README.md` is the only file GitHub
renders on the repo landing page, and Claude Code auto-discovers `CLAUDE.md` at the
root specifically — inside `docs/` it would silently never load. Those two are
load-bearing where they are.
**Going forward:** New docs go in `docs/` and get an index row in `docs/README.md`.

### D-005 — Started this decisions log
**Decided:** Track findings and decisions in `docs/DECISIONS.md`, append-only.
**Why:** The reasoning behind choices in this project (keep iOS, don't redeploy, Node
holds no AI logic) currently lives only in conversation and in someone's head. Written
down, it survives, and it's directly reusable when explaining the project in an
interview — "here's my decision log" is a strong signal on its own.

### D-004 — No redeployment; AWS section stays in past tense
**Decided:** Do not redeploy. `README.md` keeps the full AWS Deployment section but
states the environment **was** deployed and has since been torn down.
**Why:** The AWS free tier expired and the account was deleted. The work was real and
the infrastructure experience (EC2 + RDS in a private subnet, Nginx, multi-stage prod
builds, memory tuning for a 1 GB box) is worth documenting accurately. Deleting the
section would erase genuine experience; claiming a live instance would be false.
**Also considered:** Oracle Cloud Always Free (4 ARM vCPU / 24 GB, no expiry) was the
best free redeployment target; Railway/Render/Fly.io were ruled out because they don't
expose a Docker socket, which `code-runner` requires for sandboxed execution.
**Going forward:** A recorded demo video + README GIFs are the substitute for a live
link — no API quota to exhaust, no broken link for a recruiter to click.

### D-003 — Keep the iOS app, but demote it in the README ⚠️ *superseded by D-007*
**Decided:** `ios/` stays. Its README billing shrinks — out of the headline, one
compressed section instead of co-equal weight with the core.
**Why:** Deleting has no upside; nobody penalizes an extra client, and "one backend,
two native clients with feature parity" is uncommon. But the project's story is
RAG + microservices + sandboxed execution, and iOS is orthogonal to all three — every
line of README space it takes is space not spent on what actually differentiates the
project.
**Revisit if:** the Xcode project stops building. An app that doesn't compile is a
liability, not a bonus.
**Outcome:** reversed the same day — see D-007. The "revisit if" clause turned out to be
the whole argument: not wanting to re-verify the build *is* the liability condition.

### D-002 — `.cursorrules` replaced by `CLAUDE.md`
**Decided:** Deleted `.cursorrules`; wrote `CLAUDE.md` at the repo root.
**Why:** Tooling changed. The old file also mixed aspirational product spec with actual
conventions; `CLAUDE.md` carries only what's true of the code today, plus an explicit
*Known gaps* section so those aren't rediscovered every session.

### D-001 — Architecture invariant: Node orchestrates, Python does AI
**Decided (pre-existing, recorded here):** The Express backend contains zero ML/LLM
logic. Anything generated, evaluated, transcribed, or embedded goes over REST to the
FastAPI `ai-service`.
**Why:** Keeps each service small and independently deployable, and lets each side use
its natural ecosystem (LangChain + Chroma in Python, Express + pg in Node).
**Going forward:** This is the rule the whole repo is organized around. Adding an LLM
call to `backend/` is a violation, not a shortcut.

---

## Open findings (not yet decisions)

Things observed in the code that need a call made on them.

| # | Finding | Where |
|---|---|---|
| F-01 | `backend/src/__tests__/` and `ai-service/tests/` exist but are **empty**; no test runner configured in either service | both |
| F-02 | No CI of any kind — no `.github/` directory | repo root |
| F-03 | Sandbox containers run as `User: "root"` despite the images defining a `runner` user; no `CapDrop`, `no-new-privileges`, `ReadonlyRootfs`, `PidsLimit`, or CPU quota | `code-runner/src/runner.ts:82` |
| F-04 | Rate limiting is one global 500 req/15min bucket — a single user can exhaust the whole LLM API quota | `backend/src/index.ts` |
| F-05 | `memoryKb` on submissions is never measured, always null | `code-runner/src/runner.ts` |
| F-06 | ~~Socket.IO is wired on both ends but only emits a `hello` — realtime is unused scaffolding~~ — closed by D-078: the authenticated `/peer` namespace carries peer interviews | `backend/src/index.ts`, `web/src/lib/socket.ts` |
| F-07 | Email verification and password reset generate valid tokens, but emails are only `console.log`ed — no SMTP | `backend/src/routes/auth.routes.ts` |
| F-08 | RAG corpus is 34 hand-written documents — the weakest point in the project's strongest story | `ai-service/seed_data/documents.json` |
| F-09 | ~~Web and iOS hand-mirror backend types~~ — narrowed by D-007 (iOS removed); contract and generated types by D-062; closed by D-064: `web/` uses the generated client | `web/src/lib/api.ts` |
| F-18 | `brendangregg` feed ingested four entries all titled "Brendan Gregg's Blog" — the feed appears to link to the index page rather than individual articles, so those chunks are low value | `ai-service/app/ingest/sources.py` |
| F-19 | ~~`FetchLimiter` counters are in-process, so limits are per-instance. A multi-instance deployment would multiply the global daily cap by the instance count; needs Redis~~ — closed by D-063: Redis-backed, atomic check-and-reserve; the backend limiters moved to Redis too | `ai-service/app/ingest/limits.py` |
| F-20 | ~~Live *discovery* depends on Gemini search grounding, which returns 429 on the free tier (D-038)~~ — closed by D-084: discovery is off, since a paid search costs as much as an interview; the write-back path stays | `ai-service/app/ingest/live.py` |
| F-21 | ~~Company tags are too broad: Amazon 149/150, Microsoft 139, Google 125~~ — closed by D-044: curated 3–5 per problem in `curation.py`, Amazon now 91, no company below 20 | `scripts/problemgen/curation.py` |
| F-22 | ~~The `editorial` column is never written; all 150 problems have none~~ — closed by D-044: `problem_editorials.json`, seeded and rendered as sections | `backend/problem_editorials.json` |
| F-23 | ~~`apiLimiter` is mounted on `/api` before any auth middleware, so `req.user` is never set there and it always keys on IP, despite the "key on the authenticated user" comment. Users behind one NAT share 500 requests per 15 minutes. `llmLimiter` is unaffected (mounted after `requireAuth`)~~ — closed by D-053: `optionalAuth` runs first | `backend/src/index.ts`, `backend/src/middleware/rate-limit.middleware.ts` |
| F-16 | ~~`EmbeddingService` has no fallback on *error*~~ — closed by D-016, then on purpose by D-084: it retries the same model, because another model's vectors can't share the collection | `ai-service/app/rag/embeddings.py` |
| F-17 | Retrieval metrics are identical with and without the company/stage metadata filter, so the filter currently buys nothing measurable on this corpus. Re-test after Phase 4 expands it | `ai-service/app/interview/orchestrator.py` |
| F-14 | 4 pre-existing `react-hooks` lint errors in `web/`: `setState` called synchronously in effects (theme-provider, paths/[slug], problems/[id]) and `Date.now()` called during render (dashboard "days ago" label). CI lint for `web` is `continue-on-error` until fixed | `web/src/` |
| F-15 | `UUID_REGEX` is defined independently in at least 3 route files instead of being imported from `interview-state.service.ts`, which already exports it | `backend/src/routes/` |
| F-11 | `problems.companies[]` contains both `Facebook` (3) and `Meta` (12) as separate tags for the same company | `backend/leetcode_problems.json` |
| F-12 | ~~Only 42 problems seeded~~ — closed by Phase 7 (D-042, D-043): 150 problems, 43/64/43, all verified in four languages | `backend/leetcode_problems.json` |
| F-13 | Problems are tagged with 13 companies but only 4 have interview profiles; Microsoft has 38 tagged problems and no profile | `ai-service/app/interview/company_profiles.py` |
| F-10 | `notes.txt` held the live RDS master password and EC2 IP in plaintext. Correctly gitignored, never committed, and since deleted along with the AWS account — no exposure, recorded for completeness | *(removed)* |
