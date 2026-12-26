#!/bin/bash
# Create a blank Pi agent directory, docs, and launcher.
# Reuses the already-installed Pi binary at ~/.pi/agent/bin/pi.
# Does not install extensions and does not copy secrets or sessions.

set -euo pipefail

usage() {
  cat <<'EOF'
Usage: create-blank-agent.sh NAME

NAME uses letters, numbers, and hyphens. Example:
  create-blank-agent.sh work

Creates:
  ~/.pi-NAME/agent/          blank Pi config
  ~/.pi-NAME/docs/           launcher copy and notes
  ~/.local/bin/pi-NAME-vps   runnable launcher

The launcher loads ~/.pi-NAME/agent/.env and starts Pi with --agent-dir.
EOF
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi

if [ "$#" -ne 1 ]; then
  usage >&2
  exit 1
fi

NAME="$1"
if ! [[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9-]*$ ]]; then
  echo "[FAIL] NAME must start with a letter or number and use only letters, numbers, and hyphens." >&2
  exit 1
fi

PI_BIN="$HOME/.pi/agent/bin/pi"
ROOT="$HOME/.pi-$NAME"
AGENT_DIR="$ROOT/agent"
DOCS_DIR="$ROOT/docs"
LAUNCHER_NAME="pi-$NAME-vps"
DOCS_LAUNCHER="$DOCS_DIR/$LAUNCHER_NAME"
BIN_LAUNCHER="$HOME/.local/bin/$LAUNCHER_NAME"

if [ ! -x "$PI_BIN" ]; then
  echo "[FAIL] Pi is not installed at $PI_BIN. Install Pi first." >&2
  exit 1
fi

if [ -e "$ROOT" ]; then
  echo "[FAIL] $ROOT already exists. Choose another NAME or remove that directory first." >&2
  exit 1
fi

if [ -e "$BIN_LAUNCHER" ]; then
  echo "[FAIL] $BIN_LAUNCHER already exists. Choose another NAME or remove that launcher first." >&2
  exit 1
fi

PI_VERSION="unknown"
if [ -f "$HOME/.pi/agent/install/current-version" ]; then
  PI_VERSION="$(tr -d '[:space:]' < "$HOME/.pi/agent/install/current-version")"
fi

mkdir -p "$AGENT_DIR" "$DOCS_DIR" "$HOME/.local/bin"
chmod 700 "$ROOT" "$AGENT_DIR"

cat > "$AGENT_DIR/settings.json" <<EOF
{
  "lastChangelogVersion": "$PI_VERSION",
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-flash",
  "defaultThinkingLevel": "max",
  "compaction": {
    "enabled": true
  }
}
EOF

cat > "$AGENT_DIR/auth.json" <<'EOF'
{
  "deepseek": {
    "type": "api_key",
    "key": "$DEEPSEEK_API_KEY"
  }
}
EOF
chmod 600 "$AGENT_DIR/auth.json"

cat > "$AGENT_DIR/.env-sample" <<'EOF'
# Copy this file to .env and fill in the values.
# The launcher loads .env. It does not load .env-sample.
DEEPSEEK_API_KEY=
EOF
chmod 600 "$AGENT_DIR/.env-sample"

if [ ! -f "$AGENT_DIR/.env" ]; then
  cp "$AGENT_DIR/.env-sample" "$AGENT_DIR/.env"
  chmod 600 "$AGENT_DIR/.env"
fi

cat > "$DOCS_LAUNCHER" <<EOF
#!/bin/bash
set -a
ENV_FILE="\$HOME/.pi-$NAME/agent/.env"
[ -f "\$ENV_FILE" ] && . "\$ENV_FILE"
set +a

export NVM_DIR="\$HOME/.nvm"
[ -s "\$NVM_DIR/nvm.sh" ] && . "\$NVM_DIR/nvm.sh"

export PATH="\$HOME/.local/bin:\$PATH"
export PI_CODING_AGENT_DIR="\$HOME/.pi-$NAME/agent"
exec "\$HOME/.pi/agent/bin/pi" --agent-dir "\$PI_CODING_AGENT_DIR" "\$@"
EOF
chmod 755 "$DOCS_LAUNCHER"
cp "$DOCS_LAUNCHER" "$BIN_LAUNCHER"
chmod 755 "$BIN_LAUNCHER"

cat > "$DOCS_DIR/README.md" <<EOF
# Blank Pi agent: $NAME

This is a separate Pi agent directory. It reuses the Pi install in \`~/.pi/agent/bin/pi\`. It has no extensions.

## Paths

| Path | Role |
|---|---|
| \`$AGENT_DIR\` | Pi config for this agent |
| \`$AGENT_DIR/.env-sample\` | Template for secrets |
| \`$AGENT_DIR/.env\` | Secrets loaded by the launcher |
| \`$AGENT_DIR/auth.json\` | Tells Pi to read \`\$DEEPSEEK_API_KEY\` |
| \`$AGENT_DIR/settings.json\` | Model defaults, no packages |
| \`$DOCS_LAUNCHER\` | Stored launcher |
| \`$BIN_LAUNCHER\` | Command on PATH |

## First start

1. Put the DeepSeek key in \`$AGENT_DIR/.env\`.
2. Start this agent:

\`\`\`bash
$LAUNCHER_NAME
\`\`\`

3. Confirm Pi is using this directory. The first run creates \`sessions/\` and may write \`models-store.json\`.

Keep a long-running copy in tmux if this agent should stay up after SSH disconnects:

\`\`\`bash
tmux new -s pi-$NAME
$LAUNCHER_NAME
\`\`\`

Do not commit \`.env\`, \`auth.json\`, \`models-store.json\`, or \`sessions/\`.
EOF

echo "[ok] created blank agent $NAME"
echo "  root:     $ROOT"
echo "  agent:    $AGENT_DIR"
echo "  docs:     $DOCS_DIR"
echo "  launcher: $BIN_LAUNCHER"
echo
echo "Next: edit $AGENT_DIR/.env and set DEEPSEEK_API_KEY, then run $LAUNCHER_NAME"
