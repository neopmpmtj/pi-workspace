# plan-manager: plans and the day journal

`plan-manager` holds two things in one store: **plans** (goal, steps, notes, history) and the
**day journal** (timestamped snippets plus the shift clock). Same agent, same home, same
`plans.sqlite`; a message is triaged before any write.

- Home: `~/.pi/agent-plan-manager/plan-manager`
- Store: `plans/plans.sqlite` (working truth) · `plans/journal.jsonl` (plan write-audit, append-only)
  · `plans/entries.jsonl` (the work journal, append-only) · `plans/<id>/PLAN.md` (rendered view)
- All of `plans/` is machine-local and gitignored; nothing travels through git for now.

## Triage rule (in the agent's AGENTS.md)

1. A day snippet — "arrived at work", "lunch", "leaving", "started the truck" — is a journal
   entry. It never opens a plan.
2. A plan instruction — "start a plan for X", "add to X", "X is done", "what is open" — is a
   plan verb.
3. A question is answered from the two injected blocks (`plan_store`, `journal_store`).

A message that carries both is handled twice: clock in, then the plan verb.

## Journal verbs (deterministic, no model, no tokens)

```bash
cd ~/.pi/agent-plan-manager/plan-manager
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal in "arrived at work"'   # opens the shift
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal add "started the truck"'
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal out'                    # prints the shift length
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal open'                   # shift still running
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal today'
PI_PLAN_ACTOR=cos pi-plan-manager -p '/journal list --all --since 2026-12-01'
```

From a shell, without pi: `node --experimental-strip-types scripts/journal.ts <verb> ...`.

Rules the store enforces: `in` refuses when a shift is already open, `out` refuses when none is
(use `/journal add` for a plain note); unknown words are logged as a snippet rather than
rejected, so a hands-free "lunch break" is never lost. Times are `Europe/Lisbon`
(`PI_JOURNAL_TZ` overrides), and every entry is one audit row with session and actor.

## Why `entries` and not `journal`

`journal` / `journal.jsonl` already meant the **plan write-audit** (one line per plan mutation,
the file the database rebuilds from). The work journal is a separate table and file with its own
line numbering, so neither shadows the other.

## Answers

- Journal write → the clock time and the text, one line; the shift length only on `out`.
- Plan write → id, step number, new status, then the next open step.
- "What did I log today" → `today`; "am I in" → the injected block, or `open`.

## Proof it works

```bash
cd ~/.pi/agent-plan-manager/plan-manager && npm test      # 33 tests, incl. the journal
npx tsc --noEmit                                          # clean
```
