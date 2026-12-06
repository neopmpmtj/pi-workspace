# plan-manager: calling contract

The plan store is deterministic. Call the verbs and no model runs.

## Default call (token-free)

```bash
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "/plan list"
cd ~/.pi/agent-plan-manager/plan-manager && pi-plan-manager -p "/plan append <id> \"a step\""
```

Verbs: `new <title> [--goal "..."]` · `list [--all]` · `show <id>` · `append <id> <step>` ·
`done|doing|todo <id> <n>` · `note <id> <text>` · `pause <id> [why]` · `resume <id> [note]` ·
`close <id> [summary]`. An id may be any unique prefix.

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

`plans/<id>/plan.json` (canonical) · `PLAN.md` (rendered) · `history.jsonl` (append-only).
Git-tracked in `~/.pi`, so plans sync between the laptop and the VPS.
