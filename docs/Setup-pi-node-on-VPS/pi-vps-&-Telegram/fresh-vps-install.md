# Fresh VPS: Pi install and extra blank agents

Use this note on a new Linux VPS user account. It installs Pi once, then adds extra isolated agents the same way `~/.pi-telegram` was created: a separate directory, a launcher, and its own `.env`.

This machine today: user `pmpmt`, home `/home/pmpmt`. Replace those paths if the new VPS uses a different user.

Related notes:

- Install tracking method: `~/docs/pi-installation-track-&-report.md`
- Blank-agent script: `~/docs/pi-vps/create-blank-agent.sh`

---

## What a working Pi setup needs

A blank extra agent is only the config directory. The rest still has to exist on the VPS:

| Piece | Why it is needed |
|---|---|
| Node.js 22.19 or newer | Pi runs on Node. This account uses nvm and Node `v24.24.0`. |
| Pi install in `~/.pi/agent` | Extra agents reuse `~/.pi/agent/bin/pi`. They do not get a second Pi binary. |
| `~/.local/bin` on PATH | Launchers such as `pi-vps` and `pi-work-vps` live there. |
| Execute bit on each launcher | A launcher without `chmod +x` fails with Permission denied. |
| Model access | DeepSeek needs `DEEPSEEK_API_KEY` in that agent's `.env`, plus `auth.json` pointing at `$DEEPSEEK_API_KEY`. |
| `.env` filled from `.env-sample` | The launcher loads `.env`. The sample file is only a template. |
| `--agent-dir` and `PI_CODING_AGENT_DIR` | These keep the extra agent off `~/.pi/agent`. |
| First start | Pi then creates `sessions/` and may write `models-store.json`. |
| tmux, if the agent must stay up | SSH logout stops a foreground Pi. Telegram-style runtimes need tmux or another supervisor. |

Leave these out of a blank agent: extensions, `telegram.json`, copied sessions, copied `tmp/`, and secrets from another agent.

---

## 1. Prepare the account

Log in as the user who will run Pi. Install Node with nvm if `node -v` is missing or older than 22.19:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 24
node -v
npm -v
```

Confirm PATH will find user commands:

```bash
mkdir -p ~/.local/bin
grep -n 'local/bin' ~/.bashrc
```

If `~/.local/bin` is missing from PATH, add this line to `~/.bashrc`, then open a new shell:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

Optional, for agents that must keep running:

```bash
sudo apt-get update
sudo apt-get install -y tmux
tmux -V
```

This VPS has tmux 3.4. If Pi cannot tell `Shift+Enter` from `Enter` inside tmux, follow Pi's tmux notes and then restart the tmux server.

---

## 2. Install Pi

Save and read the installer before running it if you want a file list. The tracking note in `~/docs/pi-installation-track-&-report.md` has the snapshot commands.

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

Decline “start now” if you want to inspect installer files first. Then:

```bash
source ~/.bashrc
command -v pi
pi --version
ls -la ~/.pi/agent/bin
```

The installer puts the command in `~/.pi/agent/bin/pi`. Accept the PATH prompt so `~/.bashrc` contains:

```bash
export PATH="$HOME/.pi/agent/bin:$PATH"
```

If `npm` fails with `ECONNRESET`, retry. The npm cache under `~/.npm` usually remains.

---

## 3. Configure the default agent

Start Pi once in the folder you want it to work in:

```bash
cd ~
pi
```

Then either run `/login` and choose DeepSeek, or write the same files this account already uses.

`~/.pi/agent/.env`:

```bash
DEEPSEEK_API_KEY=your-key-here
```

`~/.pi/agent/auth.json`:

```json
{
  "deepseek": {
    "type": "api_key",
    "key": "$DEEPSEEK_API_KEY"
  }
}
```

`~/.pi/agent/settings.json` can keep the model defaults:

```json
{
  "lastChangelogVersion": "1.11.0",
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-flash",
  "defaultThinkingLevel": "max",
  "compaction": {
    "enabled": true
  }
}
```

Protect the secret files:

```bash
chmod 600 ~/.pi/agent/.env ~/.pi/agent/auth.json
```

Create the local wrapper `~/.local/bin/pi-vps`:

```bash
cat > ~/.local/bin/pi-vps <<'EOF'
#!/bin/bash
set -a
ENV_FILE="$HOME/.pi/agent/.env"
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
set +a

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

export PATH="$HOME/.local/bin:$PATH"
exec "$HOME/.pi/agent/bin/pi" "$@"
EOF
chmod +x ~/.local/bin/pi-vps
```

Start the default TUI with:

```bash
pi-vps
```

---

## 4. Create an extra blank agent

Copy the script onto the new VPS, or keep it in `~/docs/pi-vps/`. Then:

```bash
chmod +x ~/docs/pi-vps/create-blank-agent.sh
~/docs/pi-vps/create-blank-agent.sh work
```

That command creates:

| Path | Role |
|---|---|
| `~/.pi-work/agent/` | Blank Pi config, mode `700` |
| `~/.pi-work/agent/settings.json` | Model defaults, no packages |
| `~/.pi-work/agent/auth.json` | Reads `$DEEPSEEK_API_KEY` |
| `~/.pi-work/agent/.env-sample` | Empty template |
| `~/.pi-work/agent/.env` | Copied from the sample; fill this in |
| `~/.pi-work/docs/pi-work-vps` | Stored launcher |
| `~/.pi-work/docs/README.md` | Notes for this agent |
| `~/.local/bin/pi-work-vps` | Runnable copy of the launcher |

Fill the key:

```bash
nano ~/.pi-work/agent/.env
```

Start it:

```bash
pi-work-vps
```

The first start creates `~/.pi-work/agent/sessions/` and may write `models-store.json`. That is expected.

To keep it running after SSH disconnects:

```bash
tmux new -s pi-work
pi-work-vps
```

Detach with `Ctrl-b` then `d`. Reattach with `tmux attach -t pi-work`.

---

## 5. Add Telegram later, on its own agent

A blank agent has no Telegram package. If you want a bot, give it a dedicated agent directory and a dedicated bot. Two running Pi processes must not poll the same bot.

On this VPS the Telegram runtime is already `~/.pi-telegram/agent`, started with `pi-telegram-vps`. Recreate that only on a fresh VPS, after the blank-agent layout exists:

```bash
~/docs/pi-vps/create-blank-agent.sh telegram
# edit ~/.pi-telegram/agent/.env and add TELEGRAM_BOT_TOKEN
pi-telegram-vps install npm:@llblab/pi-telegram
```

Then start `pi-telegram-vps` in tmux and finish Telegram setup in that session. Keep `botUsername`, `botId`, and `allowedUserId` as literals in `telegram.json`. The bot token may be `$TELEGRAM_BOT_TOKEN`.

---

## 6. Files you can keep, and files you must not publish

Safe to keep in notes or a private docs repo:

- this guide
- `create-blank-agent.sh`
- launcher scripts, because they contain paths and variable names
- `.env-sample`
- `settings.json` with model defaults

Keep private, mode `600`:

- any `.env`
- `auth.json`
- `models-store.json`
- `telegram.json`
- `sessions/`
- `tmp/`

`botId` and `allowedUserId` identify the bot and the Telegram user even when the token is stored elsewhere.

---

## 7. Checks after a fresh install

```bash
node -v
pi --version
command -v pi-vps
ls -l ~/.local/bin
ls -ld ~/.pi/agent
tail -n 20 ~/.bashrc
```

For an extra agent named `work`:

```bash
command -v pi-work-vps
ls -la ~/.pi-work ~/.pi-work/agent ~/.pi-work/docs
pi-work-vps --version
```

If a launcher says Permission denied:

```bash
chmod +x ~/.local/bin/COMMAND
```

If `pi` is not found, `source ~/.bashrc` or open a new terminal.

---

## 8. Current layout on this VPS

| Runtime | Directory | Command | Packages |
|---|---|---|---|
| Local SSH TUI | `~/.pi/agent` | `pi-vps` | none required |
| Telegram bot | `~/.pi-telegram/agent` | `pi-telegram-vps` | `npm:@llblab/pi-telegram` |
| Future blank agent | `~/.pi-NAME/agent` | `pi-NAME-vps` | none |

The two live runtimes must stay separate. Extra blank agents follow the Telegram directory layout, with no extension until you install one on purpose.
