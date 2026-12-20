# Financials sibling — money recorder and invoice intake

The `financials` sibling records spending and income in the **Financials** Google Sheet and runs
Gmail invoice intake from a 15-minute timer on the VPS.

## Shape

| Item | Value |
| --- | --- |
| Home | `~/.pi/agent-financials/financials` |
| Env | `~/.pi/agent-financials/.env` (mode 600; provider keys, `GOG_ACCOUNT`, `GOG_KEYRING_PASSWORD`, `GOG_KEYRING_BACKEND`, `TELEGRAM_BOT_TOKEN`) |
| Launcher | `~/.local/bin/pi-financials` (scaffold-generated; sources only this sibling's `.env`) |
| Call from COS | `cd ~/.pi/agent-financials/financials && pi-financials -p "<money statement or question>"` |
| Instructions | `AGENTS.md` (standing orders) · `docs/CALLING.md` (contract) |
| Sheet | `Financials`, id `1DoR-yCeDKj8xFEN5MGQlTucg8QVtx8hD8whDNwICr-M` — pointer `store.json` |
| Wrapper | `bin/fin` — the only route to the Sheet (no delete; `--dry-run`; every write read back) |
| Invoice intake | `bin/invoices` — `scan` (Gmail), `photo` (local image/scan), `senders`/`allow`/`block` |
| Gmail label | `Compras-Faturas` (renamed from `Financials/Invoices` on 2026-12-20; also `bin/invoices` `LABEL` and `store.json`) |
| Notify | `bin/notify "text"` (Telegram to `~/.pi/agent/telegram.json` paired chat; `--check` sends nothing) |
| Timer units | `~/.pi/scripts/systemd/financials-invoices.{service,timer}` → `~/.config/systemd/user/` (VPS only) |
| Logs | `~/.pi/agent-financials/financials/logs/` (`fin.jsonl`, `changes.jsonl`, `invoices.jsonl`) |

Per-host runtime state (gitignored): `state/invoices.json`, `files/` (receipt evidence by content
hash), `tmp/` (PDF/page renders), `settings.json`.

History: the original specialist lived at `~/.pi/financials` with an old-style subagent definition
(`~/.pi/agent/agents/financials-agent.md`) and was archived on 2026-11-02 to
`~/.pi.archived-20261102/dot-pi/financials`. Restored as the sibling `financials` on 2026-12-20; the
archive is left untouched. The one-shot `migrate-voicediary-finance.py` stays only in the archive and
must never be re-run (it clears both data regions).

## Check it

```bash
cd ~/.pi/agent-financials/financials
./bin/fin read items --limit 2            # live read, token-free
./bin/fin summary --from 2026-11-01 --to 2026-12-20
./bin/notify --check                     # token + chat id, sends nothing
systemctl --user list-timers financials-invoices.timer
journalctl --user -u financials-invoices.service -n 20
```

## Invoice intake timer (VPS only — one scanner per mailbox)

`bin/invoices scan` finds PDF attachments from allowlisted senders, reads them with DeepSeek vision
(second opinion on mismatch), records through `fin`, labels/archives the email and notifies on
Telegram. A normal run looks back at most 30 days; an explicit `--since YYYY-MM-DD` is honoured as
given (one-off backfill).
Matches are processed **oldest first** (first in, first processed): the scan fetches every match
in the window (`gog ... search --all`), sorts by message date ascending, then applies `--max` (25).
Invoice-level discounts (e.g. `Desconto Cartão Utilizado`, `Saldo Pingo Doce`, `TOTAL POUPANÇA`)
are kept out of the article line totals: lines keep their printed totals (sum = `total_gross`), the
discount is recorded in `total_discount` and on the last article's `discount` field, and the reading
is accepted when `total_gross - total_discount = total_payable`. A zero payable never becomes an
`INVOICE TOTAL (detail disputed)` placeholder.

An invoice that cannot be read, or whose lines do not reconcile even after the second opinion, is
**flagged on Telegram and nothing is recorded** (one flag per problem; the scan retries quietly).
`fin` refuses non-positive amounts, so no row can enter as 0 or a disputed placeholder.

```bash
cp ~/.pi/scripts/systemd/financials-invoices.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now financials-invoices.timer
```

Try by hand (writes nothing): `./bin/invoices scan --dry-run`; after a gap, catch up with
`./bin/invoices scan --since 2026-11-01` (dry-run first). The timer is `Persistent=true`, so enabling
it after a pause runs the service immediately once.

Disable/remove: `systemctl --user disable --now financials-invoices.timer` and remove the two unit
files from `~/.config/systemd/user/`.

## Rollback

Disable the timer, then remove `~/.pi/agent-financials/` (and `~/.local/bin/pi-financials`). The old
tree remains in `~/.pi.archived-20261102/dot-pi/financials`; the Sheet is untouched by a rollback and
never had a delete verb (rows are hidden with `is_deleted=TRUE` and a reason).
