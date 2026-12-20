# gog-inbox-digest — twice-daily read-only Gmail digest

A systemd user timer runs `~/.pi/agent/scripts/gog-inbox-digest.py` at **08:30 and 18:00
Europe/Lisbon** (`Persistent=true`; a missed run replays after downtime). The script reads
Gmail INBOX through `gog` and sends a compact numbered digest to Pedro's Telegram via the
Bot API. No model, no tokens. **Read-only on Gmail:** it never marks read, archives, labels,
or sends mail.

## What the digest shows

- **🆕 NEW** — inbox ids not previously seen by the digest (suppressed on the very first
  baseline run).
- **📌 AWAITING YOU** — unread mail, most recent first.
- **🧾 COUSIN JOE** — Joe's messages typed (Mapa / Recibos / Logotipo / PDF merge / outro).
- **🏷️ NOISE / 🔔 NOTICES** — known senders from the registry. It also watches the
  **Notices/Services** Gmail label for the last 7 days (`label:"Notices/Services"
  newer_than:7d`), so notices that Gmail filters file straight into that label (skipping
  INBOX) still appear in the digest. Only INBOX unread counts as AWAITING YOU.
- **❓ NEW SENDERS** — unknown senders, grouped with count and a sample subject; the digest
  never blocks or actions them — Pedro says add or block, then the registry is edited.

Every displayed mail item gets **one action number** across sections. The number → id map
is written to `~/.pi/agent/state/email/last-digest.json`, so a reply like
"2 archive · 3 label Noise/Newsletters · 4 read" is resolved by the agent against the last
digest and executed with `gog gmail` only as instructed.

## Files

| Purpose | Path |
| --- | --- |
| Script | `~/.pi/agent/scripts/gog-inbox-digest.py` |
| Units | `~/.pi/scripts/systemd/gog-inbox-digest.{service,timer}` → `~/.config/systemd/user/` |
| Sender registry | `~/.pi/agent/state/email/senders.json` (`senders[]` with category noise/notice/invoice/…, `blocked[]`) |
| Seen ids | `~/.pi/agent/state/email/seen.json` (cap 1000) |
| Last digest map | `~/.pi/agent/state/email/last-digest.json` |
| Log | `~/.pi/agent/logs/gog-inbox-digest.log` |

State directory is per-host (gitignored). Registry seeded from the retired OpenClaw digest
on 2026-12-20.

## Commands

```bash
systemctl --user status gog-inbox-digest.timer
systemctl --user list-timers gog-inbox-digest.timer
systemctl --user start gog-inbox-digest.service    # deliver now

# print only — no Telegram, no state change
~/.pi/agent/scripts/gog-inbox-digest.py --dry-run
~/.pi/agent/scripts/gog-inbox-digest.py --no-send
```

## Gotchas

- Seen ids are saved only after a successful Telegram delivery, so a failed send does not
  swallow NEW mail — the next run shows it again.
- `gog` lives in `~/.pi/agent/bin/gog`; the service PATH puts that first, and the script
  also falls back to `shutil.which("gog")` and that path.
- Credentials come from `~/.pi/agent/.env` (`GOG_KEYRING_PASSWORD`, `GOG_ACCOUNT`,
  `TELEGRAM_BOT_TOKEN`); the chat id is `profiles.default.allowedUserId` in
  `~/.pi/agent/telegram.json`.
- If a sender looks miscategorised, edit `senders.json` (first substring match wins; more
  specific entries first).
