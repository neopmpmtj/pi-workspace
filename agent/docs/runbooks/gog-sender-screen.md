# gog-sender-screen — ask about every new unknown sender

`gog-sender-screen.timer` runs `~/.pi/agent/scripts/gog-sender-screen.py` every 4 hours
(00, 04, 08, 12, 16, 20 Europe/Lisbon; `Persistent=true`). Each run does one cheap
read-only Gmail search: `in:inbox newer_than:1d` (max 100). Any From that matches
neither `state/email/senders.json` `senders[]` nor `blocked[]` is a new sender; the
script sends ONE Telegram message per run and records it as pending, so it is asked
once only. No model, no tokens. No Gmail writes.

Message:
```
❓ NEW SENDER — reply: block | keep <label> | keep inbox
<From> — «subject» (×N)
```

## Answering (the agent acts, not the script)

| Reply | What the agent does |
| --- | --- |
| `block` | `gog gmail settings filters create --from <addr> --trash`; add to `blocked[]` with the filter id; trash the existing inbox message(s); clear pending |
| `keep <label>` | add `senders[]` entry with the label's category; if the label exists (TAAFT, Notices/Services, Jobs) also create a Gmail filter label + skip INBOX |
| `keep inbox` | add `senders[]` entry only; mail stays in INBOX and shows in the digest |

Pending state: `~/.pi/agent/state/email/pending-senders.json` (address → from, count,
sample subject, first/last seen). The digest's ❓ NEW SENDERS section shows pending
senders too. Log: `~/.pi/agent/logs/gog-sender-screen.log`.

## Files

| Purpose | Path |
| --- | --- |
| Script | `~/.pi/agent/scripts/gog-sender-screen.py` |
| Units | `~/.pi/scripts/systemd/gog-sender-screen.{service,timer}` → `~/.config/systemd/user/` |
| Registry | `~/.pi/agent/state/email/senders.json` |
| Pending | `~/.pi/agent/state/email/pending-senders.json` |
| Log | `~/.pi/agent/logs/gog-sender-screen.log` |

## Commands

```bash
systemctl --user status gog-sender-screen.timer
systemctl --user list-timers gog-sender-screen.timer
systemctl --user start gog-sender-screen.service

# print only — no Gmail query, no send, no state change
~/.pi/agent/scripts/gog-sender-screen.py --dry-run
~/.pi/agent/scripts/gog-sender-screen.py --simulate "Someone <someone@example.com>"
```

Cadence is deliberate: every 4 hours (Pedro, 2026-12-20), not 15 minutes — one small
Gmail query per run beside the Joe timer's search keeps the Gmail API quota comfortable.
