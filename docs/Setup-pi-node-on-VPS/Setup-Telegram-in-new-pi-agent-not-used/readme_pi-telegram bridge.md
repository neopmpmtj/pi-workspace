# Pi Telegram bridge

A Telegram bot that forwards your messages to the [Pi coding agent](https://pi.dev) and streams replies back. Runs as a **systemd user service** with long polling (no webhook/public IP needed).

## Layout

| Path | Purpose |
|---|---|
| `bot.js` | The bridge (plain Node ESM, no npm dependencies) |
| `~/.config/systemd/user/pi-telegram-bot.service` | systemd unit |
| `~/.pi/agent/.env` | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_IDS` |
| `~/.pi/agent/telegram-sessions/` | Bot's persistent Pi sessions (survive restarts) |
| `.update-offset` | Last processed Telegram update (runtime artifact) |

## Config (`~/.pi/agent/.env`)

```
TELEGRAM_BOT_TOKEN=<token>
TELEGRAM_ALLOWED_IDS=<comma-separated numeric user IDs>
```

Optional: `PI_CWD` (agent working dir, default `$HOME`), `PI_SESSION_DIR`.

The bot uses the Pi SDK, so it inherits the model/provider configured in
`~/.pi/agent/settings.json` and `~/.pi/agent/auth.json`.

## Authorization

Only private chats from IDs in `TELEGRAM_ALLOWED_IDS` are accepted. Group
chats are ignored. While the allowlist is empty the bot is in **setup mode**:
it replies to anyone with their numeric ID so you can add it.

## Service management

```bash
systemctl --user daemon-reload                      # after editing the unit
systemctl --user restart pi-telegram-bot            # after changing .env
systemctl --user status pi-telegram-bot
journalctl --user -u pi-telegram-bot -f             # live logs
```

## Start on boot

The service is enabled in the user manager. To make the user manager (and the
bot) start at boot without logging in, enable lingering (once, needs sudo):

```bash
sudo loginctl enable-linger pmpmt
```

## Bot commands

- `/start`, `/help` — usage
- `/new` — start a fresh session
- `/stop` — abort the current run
- `/status` — session/model info
- `/id` — show your numeric Telegram ID
- anything else → forwarded to the agent; photos are attached as images
