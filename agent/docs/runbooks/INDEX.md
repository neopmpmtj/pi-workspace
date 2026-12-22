# Runbooks — start here

One index for everything in this folder. Three groups: **safety** (never archive), **host &
sync** (the two-machine setup), and **topic** runbooks (feature how-to). Every runbook here is
protected from `/archive` — see "Protecting or archiving a doc" at the bottom.

## Safety & recovery — read before deleting anything

| Doc | What it answers |
| --- | --- |
| [what-must-remain.md](what-must-remain.md) | what may never be deleted, in tiers; what the nightly backup covers |
| [host-parity-laptop-vps.md](host-parity-laptop-vps.md) | how the laptop and VPS are kept identical: scripts, hooks, timers, decisions, gotchas |
| [laptop-sshd-tailscale-only.md](laptop-sshd-tailscale-only.md) | the VPS→laptop ssh path (Tailscale-only) that makes the nightly live parity check possible |

## Host, sync & deployment

| Doc | What it answers |
| --- | --- |
| [vps-agent-parity.md](vps-agent-parity.md) | earlier replica notes (superseded by host-parity-laptop-vps.md, kept for history) |
| [vps-telegram-bridge.md](vps-telegram-bridge.md) | the Telegram bridge on the VPS: bot, owner, single-poller rule |
| [pi-config-terminal-toggles.md](pi-config-terminal-toggles.md) | `pi-config` from bash: every gate, mode and phrase |
| [agent-sudo-passwordless.md](agent-sudo-passwordless.md) | passwordless sudo for the agent: the `host-sudo-mode.sh` toggle, why OFF is free and ON costs a password, the narrow-rule and askpass alternatives, actions still handed back to the human |
| [prompt-build-recall.md](prompt-build-recall.md) | the previous session's last N exchanges pre-loaded into the system prompt (`promptBuild.recall`): setting, which session counts as previous, cost/caching, failure modes |
| [mode-switch.md](mode-switch.md) | the mode-switch hook (1-Personal … 5-Research, 6-Plan) |

## Topic runbooks

| Doc | What it answers |
| --- | --- |
| [calendar-routing.md](calendar-routing.md) | calendar node: classify → create event without a chat turn |
| [calendar-routing-on-vps.md](calendar-routing-on-vps.md) | the same routing on the VPS |
| [reminder-routing.md](reminder-routing.md) | reminder node: store vs Google Tasks writer |
| [plan-manager-journal.md](plan-manager-journal.md) | plan-manager also journals the day: intake triage, `/journal in` / `out` / `add` / `open` / `today`, why `entries` is not `journal` |
| [gog-new-oauth-client.md](gog-new-oauth-client.md) | creating the Google OAuth client |
| [gog-oauth-consent-screen.md](gog-oauth-consent-screen.md) | publishing the consent screen, re-consent chain |
| [gog-add-tasks-scope.md](gog-add-tasks-scope.md) | adding the Tasks scope |
| [gog-token-keepalive.md](gog-token-keepalive.md) | keeping the gog token alive |
| [gog-cousin-joe-auto.md](gog-cousin-joe-auto.md) | Cousin Joe "Mapa de Fornecedores" automation: every 15 min, its state/lock/log, dry-run |
| [gog-inbox-digest.md](gog-inbox-digest.md) | twice-daily read-only Gmail digest to Telegram: groups, numbering, sender registry, reply-by-number loop |
| [gog-sender-screen.md](gog-sender-screen.md) | new unknown sender watcher every 4 h: Telegram ask `block | keep <label> | keep inbox`, pending state |
| [financials.md](financials.md) | financials sibling: money recorder in the Financials Sheet via `bin/fin`, invoice intake timer, notifications, restore/history |
| [deepseek-credit-monitor.md](deepseek-credit-monitor.md) | never run out of DeepSeek credit: 30-minute free balance check, warn < USD 2.50, repeat < USD 2.00, recovery line, `/balance` |
| [google-keep-read-all.md](google-keep-read-all.md) | Keep read access |
| [voice-first-accessibility.md](voice-first-accessibility.md) | the agent talks back: one speech seam (`scripts/speech/speak.sh`), per-surface wiring, what changes in reply shape when the user cannot read |
| [lan-python-venv-hotword-cnn.md](lan-python-venv-hotword-cnn.md) | hotword CNN venv on the LAN server |
| [svg-rendering.md](svg-rendering.md) | SVG rendering pipeline |
| [artifacts-registry.md](artifacts-registry.md) | `~/.pi/artifacts`: one tree for every produced file, `/save-artifact` + `/artifacts`, per-agent and root SQLite indexes, what the indexes answer |
| [wakeword-live-listener.md](wakeword-live-listener.md) | live "Hey Pamela" detection in the TUI: the listener, `wakewordctl` on/off/restart/status/test, the threshold knobs |
| [file-dedupe-plan.md](file-dedupe-plan.md) | **active task brief** — content-based duplicate cleaner for the 1 TB USB drive and the two NTFS data disks; plan, decisions, measured disk facts |
| [ssh-host-key-changed.md](ssh-host-key-changed.md) | fix `REMOTE HOST IDENTIFICATION HAS CHANGED`: verify the new fingerprint, `ssh-keygen -R <host>`, reconnect and accept |

## Subfolders

| Folder | Contents |
| --- | --- |
| [lan-server-192.168.1.60/](lan-server-192.168.1.60/index.md) | the LAN box at `192.168.1.60`: ssh keys, file server, pi install, Ollama/RTX 3060, two-server agents. Start at its own `index.md` |

## Elsewhere in `agent/docs/`

| Doc | What it answers |
| --- | --- |
| [CHEATSHEET.md](../CHEATSHEET.md) | operator commands for this agent, one screen |
| [INBOX.md](../INBOX.md) | **open** future work only; read when asked "what is next" |
| [INBOX-DONE.md](../INBOX-DONE.md) | every closed item, one line each with date and proof; read when asked what we finished |
| [NOTES.md](../NOTES.md) | loose notes that have not earned a runbook yet |

Scripts have their own map: `docs/SCRIPTS.md` at the repo root.

## Protecting or archiving a doc

`/archive` refuses every file in this folder (and `agent/docs/*.md` and `docs/*.md`), because
removing durable instructions is exactly the mistake the guard exists to stop. Verified
behaviour:

- `/archive agent/docs/runbooks/<any>.md` → `[FAIL] /archive refuses to move …`
- `/archive agent/docs/runbooks` → refused as a directory containing protected files
- `/archive --dry-run …`, `--list`, `--undo` → always allowed

To archive a genuinely obsolete runbook: delete its line from `~/.pi/scripts/protected-paths.txt`
(or comment it), run `/archive`, then put the line back. The list is the single lever; no code
change is needed.

To add a runbook: create it here and add a row to the matching table above.
