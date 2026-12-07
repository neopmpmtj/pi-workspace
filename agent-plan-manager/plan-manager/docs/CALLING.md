# plan-manager: calling contract

Two deterministic surfaces: the **plans** store and the **work journal**. Call the verbs and no
model runs.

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

### Journal (day snippets and the shift clock)

```bash
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "/journal in \"arrived at work\""
pi-plan-manager -p "/journal add \"started the truck\""
pi-plan-manager -p "/journal out"
pi-plan-manager -p "/journal today"
pi-plan-manager -p "/journal open"
pi-plan-manager -p "/journal list --all --since 2026-12-01"
```

`in` refuses when a shift is already open, `out` refuses when none is (`/journal add` for a plain
note instead). Times are Lisbon's. Any `/journal` line that is not a known verb is logged as a
snippet — that is what makes a hands-free "lunch break" safe.

**A day snippet is never a plan.** "Arrived at work" is an entry; "mark step 3 done on plan X" is
a plan verb. Do not open a plan because someone journaled.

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
`plans/<id>/PLAN.md` (rendered view) · `plans/entries.jsonl` (the work journal, append-only, its
own line numbering, replayed into the `entries` table). All of `plans/` is machine-local and
gitignored by the user's decision (2026-12-06): nothing about a plan or an entry travels through
git for now.

## For the executing agent

The plan-manager never does the work. Read the plan, do the step, report it back:

```bash
pi-plan-manager -p "/plan show <id>"            # what to do next, with the Start section
... do the work ...
PI_PLAN_ACTOR=<your-agent> pi-plan-manager -p "/plan done <id> <n>"
PI_PLAN_ACTOR=<your-agent> pi-plan-manager -p "/plan append <id> \"<new step>\""   # plans change
```

`done` is the only honest way a step leaves the queue, and every call lands in the audit table
with your session id, so the plan's effort stays measurable. Add a `note` when a decision
changed the plan; do not rewrite `PLAN.md`.

## What a fresh session already knows

`before_agent_start` injects the open plans (id, status, done/total, last edit, next step) into
the plan-manager's own prompt, and closed plans are omitted. So "what is open?" or "carry on
with X" is answered without a first tool call. A second block carries the journal state: whether
a shift is open, since when, and today's last entries.
