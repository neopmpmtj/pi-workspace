# Calling financials

Personal money recorder: records spending and income in the **Financials** Google Sheet from plain
language, answers totals/balances/spend history, and runs Gmail invoice intake on a timer.

| Item | Value |
| --- | --- |
| Home | `~/.pi/agent-financials/financials` (`PI_CODING_AGENT_DIR`) |
| Env | `~/.pi/agent-financials/.env` (mode 600) — provider keys, `GOG_ACCOUNT`, `GOG_KEYRING_PASSWORD`, `GOG_KEYRING_BACKEND`, `TELEGRAM_BOT_TOKEN` |
| Launcher | `~/.local/bin/pi-financials` (from the scaffold; sources only this sibling's `.env`) |
| Model | `deepseek` / `deepseek-flash` / thinking `low` (`default-model.json`, hot-swappable) |
| Instructions | `AGENTS.md` — the money-recorder standing orders |
| Sheet | `Financials` — id `1DoR-yCeDKj8xFEN5MGQlTucg8QVtx8hD8whDNwICr-M`; pointer `store.json` |
| Logs | `logs/` (`fin.jsonl`, `changes.jsonl`, `invoices.jsonl`) |
| Timer | `financials-invoices.timer` (VPS only, every 15 min) from `~/.pi/scripts/systemd/` |

## Call

Plain language, chat turn (tools on):

```bash
cd ~/.pi/agent-financials/financials && pi-financials -p "<money statement or question>"
```

Examples: `spent 4.50 EUR at Pingo Doce on milk and bread`, `what did I spend in October?`,
`I received 200 EUR from a client`.

`/ask` is also available for text-only answers with no tools (it cannot read or write the Sheet):
`pi-financials -p "/ask \"how do I record a refund?\""`.

## Deterministic CLI (no model tokens)

The model uses these under the hood; COS or a script can call them directly.

```bash
bin/fin read items|records|parameters [--type T] [--from D] [--to D] [--merchant S] [--limit N]
bin/fin record --type expense|income --amount N [--merchant S] [--description S] [--date D] ...
bin/fin update items|records <id> field=value... --reason TEXT
bin/fin summary [--from D] [--to D]
bin/fin merchant list|add|alias|rename
bin/invoices scan [--since YYYY-MM-DD] [--max N] [--message ID] [--dry-run]
bin/invoices photo <image...> [--dry-run] [--date YYYY-MM-DD]
bin/invoices senders | allow <addr> | block <addr> | hold
bin/notify "text" | bin/notify --check
```

`fin` has no delete verb: wrong rows are corrected with `fin update` or hidden with `is_deleted=TRUE`
and a `--reason`. `--dry-run` prints the plan and writes nothing. Every write is read back cell by
cell and must match (`"verified": true`).

`bin/invoices scan` normally runs from the systemd user timer on the VPS; an explicit `--since` is
honoured beyond the 30-day window, for one-off backfills. `photo` is the path for an image of a
receipt/scan handed over in a chat (provide the local path).

## Not on `:8786`

Roster-only sibling (no row in `control/agents.ts`, no dashboard port).
