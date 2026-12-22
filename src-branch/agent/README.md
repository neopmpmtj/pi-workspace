# agent — seed of the `src-branch` lineage

The first sibling of the **src-branch** branch: a bare agent with **no skills**,
meant as the base we grow from.

## Paths (relative to `~`)

| Thing | Path |
| --- | --- |
| Agent home | `.pi/src-branch/agent/` |
| Credentials | `.pi/src-branch/.env` (mode 600; provider keys copied from CoS) |
| Launcher | `.local/bin/pi-agent` |
| Ledger | `.pi/src-branch/agent/logs/ledger.sqlite` |
| Calling contract | `.pi/src-branch/agent/docs/CALLING.md` |
| Manifest | `.pi/src-branch/agent/agent.json` |

Run it from any directory; the launcher sets `PI_CODING_AGENT_DIR` to the home above, so
paths inside the agent are resolved against `.pi/src-branch/agent/`.

## How to use it

```bash
# Plain chat turn — tools: read, bash
cd ~/.pi/src-branch/agent && pi-agent -p "<task in plain language>"

# One provider call, no chat turn (cheapest)
cd ~/.pi/src-branch/agent && pi-agent -p "/ask <question>"

# Token and cost report for this agent's own ledger
cd ~/.pi/src-branch/agent && pi-agent -p "/usage"
```

Interactive TUI: `cd ~/.pi/src-branch/agent && pi-agent` (same launcher without `-p`).

## Configuration

- **Model / thinking:** `.pi/src-branch/agent/default-model.json`
  (`provider`, `model`, `thinking`) — the launcher hot-swaps it on every start.
- **Tools:** `defaultTools` in `.pi/src-branch/agent/settings.json` (currently `read`, `bash`).
- **Instructions:** `.pi/src-branch/agent/AGENTS.md` — the agent's system prompt body.

## Adding skills later

Create a folder per skill beside `AGENTS.md`:

```
.pi/src-branch/agent/skills/<skill-name>/SKILL.md
```

`SKILL.md` starts with YAML front matter (`name`, `description`), then the instructions.
Pi discovers everything under `skills/` automatically; nothing else needs registering.

## What is *not* here yet

- No `skills/` folder, no extra extensions beyond the scaffold's `extensions/chat` (`/ask`, `/usage`).
- No dashboard row: the agent is not on `:8786` / `pi-config` until a row is added to
  `~/.pi/control/agents.ts`.
