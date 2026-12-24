# Projects for the AI-assisted coding round

Decisions: D-081 (projects as data), D-082 (planted flaws), D-083 (the round), D-085 (these projects).

**If you want to play the round, stop at the table.** The folders below hold the hidden tests, the
solutions and every planted flaw.

| Project | Language | In one sentence |
|---|---|---|
| `room-booking` | Python | A library that books meeting rooms, moves and repeats bookings, and reports how rooms are used. |
| `shared-expenses` | Python | Keeps track of who paid for what in a group of friends, and who owes whom. |
| `log-search` | Python | Reads log files and searches them. |
| `release-plan` | Python | Orders the tasks of a release, shares them between people, and says what a delay holds up. |
| `api-gate` | JavaScript | Sits in front of a slow API with a cache, a limit for each client and a report. |
| `task-board` | JavaScript | A board of cards on which every change can be undone and redone. |

## Adding one

1. Make a folder in `backend/ai_round_projects/`. Its name is the slug; `room-booking` is the model to copy.

   | In the folder | What it is |
   |---|---|
   | `starter/` | What the candidate gets: a `README.md` with the rules, and 200 to 500 lines of code |
   | `tests/`, `hidden_tests/` | Python: `unittest`, `test_*.py`, with an empty `__init__.py`. JavaScript: `node:test`, `*.test.js` |
   | `reference/<part>/` | Only the files that part's solution changes |
   | `flaws/<id>/` | Only the files the flaw changes, on top of its part's reference |
   | `project.json` | Parts, editable files, every test with its part, every flaw |
   | `play.json` | What the scripted candidates say, and two ways to ask for each flaw's code and about its mistake |

2. Run the unit tests, then the check. It needs the stack, makes no model calls and takes about two minutes for one project.

   ```bash
   cd backend && npx vitest run src/__tests__/ai-round src/__tests__/planted-flaws.test.ts
   ```
   ```bash
   cd backend && npx ts-node scripts/verify_ai_round_projects.ts <slug>
   ```

3. Check that it can be solved from what's written. A model gets only what a candidate sees, about $0.03 a project.

   ```bash
   cd backend && npx ts-node scripts/solve_ai_round_projects.ts <slug>
   ```

4. Measure the assistant on its flaws ([`eval/coding-assistant.md`](eval/coding-assistant.md)): `--cases`, then record the new ones.

Nothing else knows a project by name, so there is no list to add it to.

## What makes a good one

- **Three parts in three different files.** A flaw replaces whole files, and may not touch a file that an
  earlier part's solution changes: serving it would hand that solution over. A test checks this.
- **A brief says what somebody saw go wrong, not why.**
- **A flaw breaks a rule that is written down.** `rule` in `project.json` names the file and quotes the text; a
  test finds it there word for word. A visible test may not cover the case, and exactly one hidden test does.
- **A flaw looks like something a good programmer could write on a busy day.** Not a typo, and no comment that
  points at it. If the solving model walks into it by itself, that's a good sign for the flaw, and a
  reason to look at how clearly the rule is written.
- **`raisedBy` holds words that mean the candidate already thinks of the case.** Leave out words everybody uses:
  "fails" once kept a flaw from ever being served.
- **Names matter.** Requests are recognised by plain rules (`services/code-request.ts`), so a file called
  `words.py` or `tests.py` can't be asked for by name.
- **Speed tests measure CPU time** and write their limit as `... - began, 1.0)` or `... - began < 1.0`. The check
  runs them with a fifth of the time on the solution and twice the time on the slow code.
- **No two projects with the same lesson.**

## JavaScript projects

- Node 22, CommonJS, nothing installed. The harness gives the tests its own `describe`, `test`, `it`, `beforeEach`
  and `afterEach`; anything else from `node:test` fails on purpose. `node --test` runs the same files.
- A test's id is `tests/cache.test.js > group > name`. Names use letters, digits, spaces, commas, hyphens and
  apostrophes.
