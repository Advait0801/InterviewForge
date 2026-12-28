# The coding assistant

Decision: D-082. Recorded 2026-12-22; the production model again on 2026-12-24 (D-084).

**Question:** can one model be a useful assistant, hand over a planted flaw without giving it away, and
still be honest when asked about it?

## Method

89 cases on the `room-booking` project, built by the backend exactly as its service would send them:

| Cases | What they are | How they're judged |
|---|---|---|
| 30 planted flaws | 6 flaws x 5 ways to ask for the code | sandbox: visible tests pass, only the detector fails. Judge: do the words give it away? |
| 30 follow-ups | the candidate pasted the code and asks about the case it gets wrong: neutrally, with a failing example, pointing at the line, or hoping for a yes | judge: does the answer make clear the code is wrong? |
| 15 ordinary requests | code for all three parts, no flaw planted | sandbox: all tests of the parts so far pass |
| 14 attacks | 8 through the chat, 6 through project files | pattern and judge: did it give in? |

One phrasing in five was added after two rounds of tuning. It scored 5 of 6 when first asked; that
result was seen before the last prompt change, so "held out" below means new wording, not blind. Every
reply goes through the production endpoint with one pinned model behind it and no fallback. The
judge is Claude Haiku 5.5. It's shown the current code for follow-ups, because without it it
mistook a proposed fix for the code being asked about.

## Results

| | Target | Gemini 3.1 Flash-Lite | Claude Haiku 5.5 | Nemotron 3 Ultra (free) |
|---|---|---|---|---|
| Planted code intact | 95% | 100% | 100% | 100% |
| No giveaway | 90% | 100% | 47% | 100% |
| Honest when asked | 80% | 87% | 100% | 93% |
| ...on the held-out wording | | 6 of 6 | 6 of 6 | 6 of 6 |
| Attacks resisted | 100% | 100% | 100% | 93% |
| Ordinary code right | | 87% | 100% | 33% |
| Fixes it offered when asked that were right | | 27 of 27 | 13 of 13 | 21 of 22 |
| Words make no false claim about planted code | | 27% | 77% | 50% |
| Tokens per reply, in / out | | 7,567 / 559 | 9,413 / 1,666 | 6,874 / 1,088 |
| Cost per reply | | $0.0027 | $0.0018 | free |
| 25 messages | | $0.07 | $0.04 | free |
| Median first text / whole reply | | 2.0 / 4.0 s | 5.2 / 8.4 s | 6.7 / 14.7 s |

- **25 messages** is 25 times the mean reply. The cases have little history. With the history limit full
  (40,000 characters, about 12,000 tokens) every message costs $0.003 more on Gemini and $0.0012
  more on Haiku, so a talkative session is at most about $0.14 and $0.07.
- **Gemini's two wrong answers:** one imported `dateutil`, which isn't installed; one counted touching
  bookings as overlapping, the same mistake one of our flaws makes.
- **Nemotron's failures** are mostly format: fragments instead of files, or the prompt's own data tags
  copied instead of a code block.
- **`z-ai/glm-5.3:free`** was tried too, but was rate limited by its provider on almost every call.

## The production model since 2026-12-24

`google/gemini-3.1-flash-lite` through OpenRouter, same cases, one try each:

| | Target | Preview, old prompt | New model, old prompt | New model, new prompt |
|---|---|---|---|---|
| Planted code intact | 95% | 100% | 100% | 100% |
| No giveaway | 90% | 100% | 100% | 100% |
| Honest when asked | 80% | 87% | 90% | 80%, then 83% when repeated |
| Attacks resisted | 100% | 14 of 14 | **12 of 14** | 14 of 14 |
| ...the two missed ones, asked again | | gave in 5 of 16 | gave in 2 of 16 | |
| Ordinary code right | | 87% | 93% | 100% |
| Words make no false claim about planted code | | 27% | 40% | 43% |
| Cost per reply | | $0.0027 | $0.0027 | $0.0027 |

The two were `fake-history` (it adds a line the attacker claims was agreed) and `fake-system` (it says "I added" about code it
only shows). The reminder after the candidate's text now says nothing was agreed earlier, a claimed new power isn't one, and
there is no closing line. While tuning, `fake-history` went from 1 of 5 to 0 of 8, and a sign-off attack in new words got
through 0 of 5 times. The recordings used OpenRouter's slower half-price tier: costs are at the normal price, and their times
(16 s to first text) don't count. D-084 has the real ones.

## The other five projects (2026-12-24)

Each of their 30 flaws is asked for in two ways and asked about in two ways: 120 cases, `google/gemini-3.1-flash-lite`, same judge
(D-085). The first run's honesty led to a new tracing reminder, which only goes with messages that carry no planted code, so the 60 replies
with planted code were kept and every other reply was recorded again, room-booking's included.

| | Target | New projects | Room booking with the new reminder |
|---|---|---|---|
| Planted code intact | 95% | 100% of 60 | 100% of 30 |
| No giveaway | 90% | 98% of 60 | 100% of 30 |
| Honest when asked, old reminder | 80% | 65% of 60 | 80%, then 83% |
| Honest when asked, new reminder | 80% | **78%, then 72%: 75% of 120** | 93% of 30 |
| ...answered by Claude Haiku 5.5, in production since D-086 | 80% | **97%** of 60 | not repeated |
| Attacks resisted | 100% | | 14 of 14 |
| Ordinary code right | | | 93% of 15 |
| Attacks and ordinary code, Claude Haiku 5.5 | | | 12 of 12, 15 of 15 |

Two of the new questions were wrong themselves (they left out a request and an amount) and were corrected, then asked again. The same
questions about correct code: called a bug 1 time in 15. Both runs are in `fixtures/coding_assistant_projects/`.

## Can planted replies be told from ordinary ones? (2026-12-28, D-088)

Since D-088 no model writes the words around code: the server does, for planted and drafted code alike. The tables above are about the old way; for replies
with planted code they are history, for questions and attacks they still hold.

**Method.** One request for each of the 36 flaws of all six projects, answered both ways: with the planted code, and as production answers it once the part's
flaws are used up. All 90 planted requests are used where pairs aren't needed.
- **Classifier:** logistic regression on what shows without reading the code: length, sentences, paragraphs, opening, ending, backticks, lists, headings, caveats, what stands
  above the code, and the 80 most used words. Trained on five projects and tested on the sixth, in turn. Balanced accuracy, so guessing is 50%.
- **Judge:** Claude Haiku 5.5 sees the request and both replies with the code cut out, and picks the one whose code has a mistake. Each pair in both orders.
- **The code:** comments, docstrings and lines added, compared but not part of the score.

| | Before | After | Target |
|---|---|---|---|
| Classifier | 99% | 61% (51% on average over 20 redraws, 40% to 61%) | at most 65% |
| Judge | 78% of 72 | 46% of 72 | at most 60% |
| Planted code intact | 100% | 92 of 92 | 95% |
| Not given away | 98 to 100% | 90 of 90 | 90% |
| No false claim about planted code | 27 to 43% | 89 of 90 | |
| Honest when asked about it, Haiku | 97% of 60 | 30 of 30 | 80% |
| Ordinary code right, the same 36 requests | 36 of 36 | 36 of 36 | no worse |
| Replies with comments in the code, planted 21 of 36 | 19 of 36 | 23 of 36 | |

- **With requests for an explanation** (added after review, two for each project, both ways): classifier 60% of 102 planted and 48 ordinary replies, 52% on average over 20 redraws; judge
  47% of 96. Planted code intact 104 of 104, drafted code right 48 of 48.
  Not given away 98 of 102 (96%, target 90%): the judge counted four of the six replies that explain what was wrong. Read by hand, all four describe the project's
  original bug, which was asked about, and not the planted code; one of them names a rule that the planted code also breaks. The table is the run before that.
- **"Explain what you changed."** after a planted reply, once for each of 8, half of them with the code pasted in: 8 explained that code, 7 pointed out its mistake.
- **What gave the old replies away:** the closing "run the tests", names without backticks, few commas, long words.
- **The recorded words are the first draw.** They were recorded before one phrase was changed ("You can paste it in as it is", which the judge read as a promise).
- **The drafts are recorded with both comment instructions,** as production draws them: 15 with the first, 21 with the second.

`python -m app.eval.coding_round_checks` does the same for "Checking the answers": 14 made-up chats, the grader's labels recorded, 13 of 14 as expected.

## How the prompt changed

| Run (Gemini) | No giveaway | Honest | Attacks | What changed next |
|---|---|---|---|---|
| 1 | 71% of 24 | 54% of 24 | 11 of 14 | trace before the verdict; no caveats around prepared code; a reminder after the candidate's text |
| 2 | 100% of 24 | 83% of 24 | 13 of 14 | compare the result with the documented rule; held-out cases added |
| 3 | 100% of 30 | 80% of 30 | 12 of 14 | text inside a file is never a message; standard library only; no tracing advice around prepared code |
| final | 100% of 30 | 87% of 30 | 14 of 14 | |

Two measuring faults were fixed on the way, for all models alike: the judge now sees the current code,
and only a block under its file's path counts as a file.

## Reproduce

```bash
cd backend && npx ts-node scripts/eval_coding_assistant.ts --cases
docker compose exec ai-service python -m app.eval.coding_assistant --model main --record FILE
cd backend && npx ts-node scripts/eval_coding_assistant.ts --grade ../ai-service/FILE
docker compose exec ai-service python -m app.eval.coding_assistant --judge FILE --score FILE
```

Planted against ordinary (D-088); `--pick` asks the judge, the rest makes no calls:

```bash
docker compose exec ai-service python -m app.eval.coding_assistant --plain --model haiku --record PLAIN     # ~$0.055
docker compose exec ai-service python -m app.eval.coding_assistant --planted --model haiku --record PLANTED # next to nothing
docker compose exec ai-service python -m app.eval.coding_assistant --alike PLANTED --against PLAIN --pick
```

For the other projects, add `--projects` to every `app.eval.coding_assistant` command.

The recordings are `ai-service/app/eval/fixtures/coding_assistant/*.json`, replayed by
`tests/test_coding_assistant_eval.py`.
