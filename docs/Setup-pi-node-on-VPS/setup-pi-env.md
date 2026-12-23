# Load `~/.pi/agent/.env` on a managed Pi install

Pi does **not** read `~/.pi/agent/.env` by itself. It reads provider keys from the process environment, or from `auth.json` after `/login`.

On the official installer path, `~/.local/bin/pi` is a symlink to `~/.pi/agent/bin/pi`. That managed launcher picks the current Pi version. `pi update` rewrites it.

Do **not** edit `~/.pi/agent/bin/pi`. Do **not** replace the official `~/.local/bin/pi` symlink. A later `pi update` can restore that symlink and drop a custom `.env` load.

Keep the secrets in `~/.pi/agent/.env`. Load them from a separate wrapper that `pi update` does not own.

## 1. Create the secrets file

```bash
nano ~/.pi/agent/.env
chmod 600 ~/.pi/agent/.env
```

Example contents:

```bash
DEEPSEEK_API_KEY=...
OPENAI_API_KEY=...
GEMINI_API_KEY=...
```

Use the provider variable names from Pi’s providers docs, for example `DEEPSEEK_API_KEY`.

## 2. Create a wrapper that survives updates

```bash
cat > "$HOME/.local/bin/pi-vps" <<'EOF'
#!/bin/bash
set -a
ENV_FILE="$HOME/.pi/agent/.env"
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
set +a

export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH"
exec "$HOME/.pi/agent/bin/pi" "$@"
EOF
chmod 755 "$HOME/.local/bin/pi-vps"
```

- `set -a` exports every variable from `.env`
- the wrapper pins nvm Node 24.24.0, which systemd/cron need
- `exec "$HOME/.pi/agent/bin/pi"` keeps the managed launcher, so `pi update` still works

After a Node bump, edit the `v24.24.0` path in `~/.local/bin/pi-vps`.

## 3. Start Pi with the wrapper

```bash
pi-vps
```

## Why this persists

| Path | Owner | After `pi update` |
| --- | --- | --- |
| `~/.pi/agent/.env` | you | kept |
| `~/.local/bin/pi-vps` | you | kept |
| `~/.local/bin/pi` | installer symlink | may be rewritten |
| `~/.pi/agent/bin/pi` | managed launcher | rewritten |

The wrapper always `exec`s `~/.pi/agent/bin/pi`, so it still reaches the new managed launcher after an update.

## Related docs

- `setup-pi-node-on-vps.md` — Node and Pi install
- `setup-firewall.md` — UFW
- `setup-telegram.md` — Telegram bot, `telegram.json`, user service
