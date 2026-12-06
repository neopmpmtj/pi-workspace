# plan-manager: calling contract

The plan store is deterministic. Call the verbs and no model runs.

## Default call (token-free)

```bash
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "/plan list"
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "/plan append <id> \"a step\""
```

Verbs: `new <title> [--goal "..."]` · `list [--all]` · `show <id>` · `append <id> <step>` ·
`done|doing|todo <id> <n>` · `note <id> <text>` · `pause <id> [why]` · `resume <id> [note]` ·
`close <id> [summary]` · `stats [<id>] [--all]`. An id may be any unique prefix.

Set `PI_PLAN_ACTOR=cos` on the call so the audit row says the chief of staff made it; the
session id is taken from Pi's own `PI_SESSION_ID`.

The same verbs from a shell, for scripts:

```bash
node --experimental-strip-types ~/.pi/agent-plan-manager/plan-manager/scripts/plan.ts list
```

## Chat turn

```bash
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "carry on with the <id> plan"
```

Use this only when the request needs judgement: deciding what the next step is, rewriting a
plan, or working out which plan the user means. The agent still writes through
`scripts/plan.ts`, never by editing `plans/*.json` or `PLAN.md`.

## Store

`plans/plans.sqlite` (working store: plans, steps, notes, interactions, journal) ·
`plans/journal.jsonl` (append-only record, the database rebuilds from it) ·
`plans/<id>/PLAN.md` (rendered view). All of `plans/` is machine-local and gitignored by the
user's decision (2026-12-06): nothing about a plan travels through git for now.
