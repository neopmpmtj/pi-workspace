# gog-cousin-joe-auto — Mapa de Fornecedores automation

Every 15 minutes the user systemd timer `gog-cousin-joe-auto.timer` runs
`~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py`, which finds Cousin Joe's
(João Rafael, `jrafaeljulio@gmail.com`) "Mapa de Fornecedores" threads in Gmail's
INBOX and runs `process_fornecedores.py` on each. No model, no tokens per run.
Moved here from OpenClaw on 2026-12-20.

## What it does, per run

1. `gog gmail search 'from:jrafaeljulio@gmail.com subject:Fornecedores in:inbox'`
2. Keeps only subjects matching `mapa(s) de fornecedores` (Recibos, Logotipo,
   Conversão de Ficheiros, CentCompras threads from Joe are never touched).
3. Pipeline, on `<messageId>`:
   - content guard: refuses any workbook without the `Docto Detecção Auto` sheet
     (exit 2; no reply) — protects against Joe's other xlsx (salary slips);
   - adds `=SUM(G{last-1}:G{last})` under the last filled value in column G;
   - uploads the finished xlsx to Drive `cousin_joe_finished_jobs`;
   - replies to Joe (CC Pedro `pmpmtj@hotmail.com`) with the attachment;
   - archives the original (removes INBOX) so it is not picked up again.
4. Telegram report to Pedro only when something was processed, skipped, or failed.

Idempotency: the pipeline archives the original; the wrapper keeps a state file so a
reply that succeeded but whose archive failed is never re-sent (it retries only the
archive). Failures retry up to 3 times.

## Files

| Purpose | Path |
| --- | --- |
| Wrapper | `~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py` |
| Pipeline | `~/.pi/agent/scripts/gog-cousin-joe/process_fornecedores.py` |
| Notes | `~/.pi/agent/scripts/gog-cousin-joe/INSTALL.md` |
| State | `~/.pi/agent/state/cousin-joe-auto.json` (per-host, gitignored) |
| Lock | `~/.pi/agent/state/cousin-joe-auto.lock` |
| Log | `~/.pi/agent/logs/cousin-joe-auto.log` |
| Units | `~/.pi/scripts/systemd/gog-cousin-joe-auto.{service,timer}` → `~/.config/systemd/user/` |

The wrapper self-loads `~/.pi/agent/.env` (`GOG_KEYRING_PASSWORD`, `GOG_ACCOUNT`,
`TELEGRAM_BOT_TOKEN`); the Telegram chat id is `profiles.default.allowedUserId` in
`~/.pi/agent/telegram.json`.

## Commands

```bash
systemctl --user status gog-cousin-joe-auto.timer
systemctl --user list-timers gog-cousin-joe-auto.timer
systemctl --user start gog-cousin-joe-auto.service   # run once now
tail -n 20 ~/.pi/agent/logs/cousin-joe-auto.log

# dry run — list pending Mapa threads, change nothing
~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py --dry-run --verbose
# no Telegram message
~/.pi/agent/scripts/gog-cousin-joe/cousin-joe-auto.py --no-alert
```

## Gotchas

- systemd user units get a minimal PATH; the `.service` puts `~/.pi/agent/bin` (where
  `gog` lives) first, and the wrapper runs the pipeline with `sys.executable` so the
  interpreter cannot be swapped for a Python without `openpyxl` (which would make the
  content guard fail closed and blacklist a real Mapa — incident 2026-11-12).
- "Guard could not verify" (missing openpyxl/unreadable download) is retryable, not a
  permanent refusal; a real refusal means the sheet is absent.
- The reply body is signed "Pedro Julio AI Assistant PI".
