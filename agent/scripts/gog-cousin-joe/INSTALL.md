# cousin-joe-auto — auto-process "Mapa de Fornecedores" requests

Deterministic automation that finds Cousin Joe (João Rafael) `Mapa de Fornecedores` emails sitting in
Gmail's INBOX and runs the existing Mapas pipeline on each — no LLM in the loop, no tokens per run.

## What it does, per run

1. `gog gmail search 'from:jrafaeljulio@gmail.com subject:Fornecedores in:inbox'`
2. Keeps only subjects matching `mapa(s) de fornecedores` (so Recibos / Logotipo / Conversão de
   Ficheiros / CentCompras threads from Joe are never touched).
3. Runs `process_fornecedores.py <messageId>`, which:
   - refuses any workbook without the `Docto Detecção Auto` sheet (exit 2 — no reply sent),
   - adds `=SUM(G{last-1}:G{last})` under the last filled value in column G,
   - uploads the finished xlsx to Drive `cousin_joe_finished_jobs`,
   - replies to Joe (CC Pedro) with the attachment,
   - archives the original (removes INBOX) → it will not be picked up again.
4. Reports to Pedro on Telegram only when something was processed, skipped, or failed.

Idempotency: the original is archived by the pipeline; the wrapper additionally keeps a state file so a
reply that succeeded but whose archive failed is never re-replied (it just retries the archive).

## Files

| Purpose | Path |
|---|---|
| Script | `~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py` |
| Pipeline it calls | `~/.pi/agent/scripts/gog-cousin-joe/process_fornecedores.py` |
| State | `~/.pi/agent/state/cousin-joe-auto.json` |
| Lock | `~/.pi/agent/state/cousin-joe-auto.lock` |
| Log | `~/.pi/agent/logs/cousin-joe-auto.log` |
| Units | `~/.pi/scripts/systemd/gog-cousin-joe-auto.{service,timer}` → `~/.config/systemd/user/` |

## Install on another host

```bash
# 1. Prerequisites: python3, gog CLI authenticated as the Gmail owner
gog auth status

# 2. Place the scripts
mkdir -p ~/.pi/agent/scripts/gog-cousin-joe
cp cousin-joe-auto.py process_fornecedores.py ~/.pi/agent/scripts/gog-cousin-joe/
chmod +x ~/.pi/agent/scripts/gog-cousin-joe/*.py

# 3. Adjust constants at the top if needed (JOE, home paths, pipeline path)

# 4. Dry run
python3 ~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py --dry-run --verbose

# 5. Units (PATH includes ~/.pi/agent/bin, where `gog` lives)
mkdir -p ~/.config/systemd/user
cp ~/.pi/scripts/systemd/gog-cousin-joe-auto.service ~/.pi/scripts/systemd/gog-cousin-joe-auto.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now gog-cousin-joe-auto.timer
systemctl --user list-timers gog-cousin-joe-auto.timer
```

Tune `Environment=PATH=` in the `.service` if `command -v gog` resolves elsewhere.

## Environment

systemd user units receive **no** `EnvironmentFile`, so the script self-loads (without overriding
existing values) from:

- `~/.pi/agent/.env`

Keys used: `GOG_KEYRING_PASSWORD` (gog keyring), `GOG_ACCOUNT`, `TELEGRAM_BOT_TOKEN` (Telegram
reporting; the chat id comes from `~/.pi/agent/telegram.json` `profiles.default.allowedUserId`).

## Modes

```bash
cousin-joe-auto.py --dry-run     # list only, no changes
cousin-joe-auto.py --verbose     # full pipeline output into the log
cousin-joe-auto.py --no-alert    # never message Telegram
```

## Exit / retry semantics

- exit `0` — pipeline success (reply + archive).
- exit `2` — content guard refused: not a Mapas workbook. Recorded in state, never retried —
  **unless** the guard could not inspect the file (`openpyxl unavailable`, `unreadable xlsx`);
  those are retried up to `MAX_RETRIES` instead of blacklisting the thread.
- exit `1` — failure; retried on the next run, up to `MAX_RETRIES` (3) attempts, then parked
  (visible in the state file under `failures`).

## Schedule

Every 15 minutes (`OnCalendar=*:0/15:00`), plus 3 min after boot. One Gmail search per run.

## Pitfalls already hit

- **`gog` not on systemd PATH** → `FileNotFoundError: 'gog'`. Fixed via `Environment=PATH=...`.
  On this host `gog` is `~/.local/bin/gog` → `~/.pi/agent/bin/gog`.
- **`python3` resolving to a different interpreter under systemd** (2026-11-12): PATH order put
  Homebrew's `python3` (3.14) ahead of `/usr/bin/python3`, and Homebrew's python has no
  `openpyxl`. The pipeline's guard then failed closed (`openpyxl unavailable`) → exit 2 → the
  wrapper recorded a **permanent refusal** and the genuine BOURBON Mapa sat unprocessed for 21 h.
  Two-part fix: the wrapper now launches the pipeline with `sys.executable` (same interpreter as
  the wrapper), and the unit's PATH puts `/usr/bin` before Homebrew. Diagnostic:
  `env -i HOME=$HOME PATH=<unit PATH> /bin/bash -c 'command -v python3; python3 -c "import openpyxl"'`.
- **Never run two pipeline instances at once** — `process_fornecedores.py` clears the Drive
  `cousin_joe_finished_jobs` folder at start. The wrapper uses `flock` for this reason.
- **Do not broaden the query to `has:attachment filename:xlsx`** — Joe also sends salary slips in xlsx.
