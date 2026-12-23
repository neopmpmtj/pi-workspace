# Talk to the VPS Pi agent via Telegram

Use a **new** BotFather bot for this VPS. Do not reuse `@pi_vps_assistant_bot`. That token is already polled by the other VPS. Two pollers make Telegram go silent.

Telegram needs no inbound firewall port. The VPS only needs outbound HTTPS.

## 0. Preconditions

- SSH works: you can log in as `pmpmt` (`setup-ssh.md`)
- Pi already answers in that SSH session
- `~/.local/bin/pi-vps` loads `~/.pi/agent/.env` and starts the managed launcher (`setup-pi-env.md`)
- Provider key already works
- You are logged in as `pmpmt`

## 1. Create the bot in Telegram

1. Open `@BotFather`
2. Send `/newbot`
3. Choose a display name
4. Choose a username ending in `bot`
5. Copy the token BotFather prints  
   Shape: `123456789:AA...`

Keep that token private.

Optional, same phone: open `@userinfobot` and copy your numeric Telegram user id. Confirm it; do not guess.

## 2. Place the token in `.env`

- File: `~/.pi/agent/.env`
- Mode: `600`

Add:

```bash
TELEGRAM_BOT_TOKEN=123456789:AA...
```

This file is loaded by `~/.local/bin/pi-vps`. Pi itself does not read `.env`.

## 3. Install the Telegram package

On the VPS, start Pi with the wrapper so `.env` is loaded:

```bash
pi-vps
```

Inside Pi:

```text
/telegram-setup
```

When asked for the token, save the reference `$TELEGRAM_BOT_TOKEN`, not a second copy of the secret.

If `/telegram-setup` is missing, leave Pi and install the package first:

```bash
pi-vps install npm:@llblab/pi-telegram
```

Then start `pi-vps` again and run `/telegram-setup`.

## 4. Place the owner id in `telegram.json`

- File: `~/.pi/agent/telegram.json`
- Mode: `600`

After setup, it should look like:

```json
{
  "profiles": {
    "default": {
      "botToken": "$TELEGRAM_BOT_TOKEN",
      "allowedUserId": 123456789
    }
  }
}
```

Replace `123456789` with your real Telegram user id.

Where each value lives:

| Value | File | Key |
| --- | --- | --- |
| Bot token | `~/.pi/agent/.env` | `TELEGRAM_BOT_TOKEN` |
| Token reference | `~/.pi/agent/telegram.json` | `profiles.default.botToken` = `$TELEGRAM_BOT_TOKEN` |
| Your Telegram user id | `~/.pi/agent/telegram.json` | `profiles.default.allowedUserId` |
| Package | `~/.pi/agent/settings.json` | `packages`: `npm:@llblab/pi-telegram` |

`allowedUserId` locks the bot to your account. Without it, the first person who sends `/start` becomes owner.

## 5. Connect and pair

Inside the same Pi session:

```text
/telegram-connect
```

Then, on the phone, open the new bot and send:

```text
/start
```

Send a short test message. Pi should answer in Telegram.

## 6. Keep it running: tmux + user service

Install tmux if needed:

```bash
sudo apt install -y tmux
```

Create `~/pi-service/pi-vps-supervisor.sh`:

```bash
mkdir -p "$HOME/pi-service"
cat > "$HOME/pi-service/pi-vps-supervisor.sh" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
TMUX=/usr/bin/tmux
SESSION=pi-vps
SOCKET=pi-vps

while true; do
  "$TMUX" -L "$SOCKET" new-session -d -s "$SESSION" -x 120 -y 40 \
    "bash -lc 'cd \"\$HOME\" && exec \"\$HOME/.local/bin/pi-vps\"'"
  sleep 20
  if "$TMUX" -L "$SOCKET" capture-pane -p -t "$SESSION" 2>/dev/null | grep -qi "telegram disconnected"; then
    "$TMUX" -L "$SOCKET" send-keys -t "$SESSION" "/telegram-connect" Enter
  fi
  while "$TMUX" -L "$SOCKET" has-session -t "$SESSION" 2>/dev/null; do sleep 10; done
  sleep 5
done
EOF
chmod 755 "$HOME/pi-service/pi-vps-supervisor.sh"
```

Create `~/.config/systemd/user/pi-vps-agent.service`:

```bash
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/pi-vps-agent.service" <<'EOF'
[Unit]
Description=Pi agent — VPS Telegram bridge
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=HOME=%h
Environment=TERM=screen-256color
WorkingDirectory=%h
ExecStart=%h/pi-service/pi-vps-supervisor.sh
ExecStopPost=-/usr/bin/tmux -L pi-vps kill-server
Restart=always
RestartSec=5
KillMode=control-group
TimeoutStopSec=60

[Install]
WantedBy=default.target
EOF
```

Enable it, and keep user services alive after logout/reboot:

```bash
systemctl --user daemon-reload
systemctl --user enable --now pi-vps-agent
sudo loginctl enable-linger pmpmt
```

Stop the interactive SSH Pi first if it is still running. Only **one** Pi process may poll this new bot.

## 7. Verify

```bash
systemctl --user is-active pi-vps-agent
tmux -L pi-vps capture-pane -p -t pi-vps | tail -5
```

Expect the unit `active`, and the Pi status line to show Telegram connected. Then send another phone message.

## 8. Rules that keep it working

- One bot token, one polling Pi
- Service starts `~/.local/bin/pi-vps`, so `.env` is loaded
- After `pi update`, restart the service: `systemctl --user restart pi-vps-agent`
- Attach to the live TUI with `tmux -L pi-vps attach -t pi-vps`
- Detach with `Ctrl+B`, then `D`

## Related docs

- `setup-ssh.md` — SSH on a fresh VPS
- `setup-pi-node-on-vps.md` — Node and Pi install
- `setup-pi-env.md` — `.env` wrapper
- `setup-firewall.md` — UFW
