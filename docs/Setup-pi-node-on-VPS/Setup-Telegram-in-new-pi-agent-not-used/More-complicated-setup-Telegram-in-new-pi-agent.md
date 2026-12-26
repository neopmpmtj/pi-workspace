# Setup Telegram bridge for the Pi agent on a Ubuntu VPS

## 1. Short guide

- **Date of this recipe:** 2026-12-23
- **Target:** the VPS from the companion recipe `Setup-pi-node-on-Vps/setup-pi-node-on-ps.md`, i.e. Ubuntu 24.04, user `pmpmt`, nvm Node 24.24.0, Pi 1.11.0 via the managed installer
- **What it builds:** a Telegram bot that forwards **your** private messages to a Pi agent session and streams replies back, as an always-on **systemd user service**
- **Transport:** Telegram **long polling** (`getUpdates`) — no public IP, no domain, no webhook, no TLS needed
- **Agent integration:** Pi **SDK** imported from the managed install; no npm packages installed, no `package-lock.json`, zero runtime dependencies beyond Node itself
- **Persistence:** the bot keeps one Pi session on disk and resumes it after restarts
- **Access control:** only numeric Telegram user IDs in `TELEGRAM_ALLOWED_IDS`; group chats are ignored
- **Streaming:** replies appear as one Telegram message that is edited as tokens arrive (throttled), then finalized; photos are attached to the agent as images
- **Boot autostart:** systemd user unit + `loginctl enable-linger`
- **Pi version at writing:** 1.11.0; the bot auto-resolves the active release through `~/.pi/agent/install/current-version`
- **Node floor:** 18 or newer (needs global `fetch`); 24.24.0 is what the unit pins

Advice in one screen:

- Create the bot with @BotFather and keep the token in `~/.pi/agent/.env`.
- The bot code is one self-contained file, `~/telegram-bot/bot.js`, no `npm install` ever.
- It imports Pi's SDK from `~/.pi/agent/install/releases/<version>/node_modules/@earendil-works/pi-coding-agent/dist/index.js`; the version comes from `current-version`, so `pi update` is picked up automatically.
- The systemd unit must use the **absolute** nvm Node path; systemd never reads `~/.bashrc`.
- Leave `TELEGRAM_ALLOWED_IDS` empty at first: the bot then replies to anyone with their numeric ID (setup mode), which solves "only me" without knowing the ID in advance.
- Run `loginctl enable-linger` once, or the service dies when the last SSH session closes.
- After changing `~/.pi/agent/.env`, restart the service. Logs: `journalctl --user -u pi-telegram-bot -f`.

Official pages:

- BotFather: https://core.telegram.org/bots/features#botfather
- Telegram Bot API (getUpdates / sendMessage / editMessageText): https://core.telegram.org/bots/api
- Pi SDK: https://docs.pi.dev/latest/sdk
- systemd user services: `man systemd.unit`, `man loginctl`

---

## 2. Step-by-step pipeline

Pipeline order: Telegram token → directories → `package.json` → `bot.js` → systemd unit → `.env` → foreground test → enable service → setup-mode ID → allowlist → linger → later updates.

### Step 0. Starting point

- The companion recipe is fully done: nvm Node 24.24.0 on PATH, Pi 1.11.0 installed, a provider logged in (`~/.pi/agent/auth.json`), and `pi` works in an SSH shell
- Outbound HTTPS to `api.telegram.org` and `api.telegram.org/file` is allowed
- You have the Telegram app and can chat with @BotFather

Verify the base:

```bash
node -v
pi --version
ls ~/.pi/agent/install/current-version
cat ~/.pi/agent/install/current-version
```

- **Expect:** `v24.24.0`, a Pi version string, and the file containing `1.11.0`
- **Why this matters:** the bot's only "dependency" is this managed Pi install; it resolves the SDK path from that `current-version` file

### Step 1. Create the bot and get a token (Telegram side)

- **Who:** you, in the Telegram app — no VPS command can do this
- **Why:** the token is the bot's only credential; the bridge needs a bot, not a webhook URL
- **Pipeline place:** before any file is written

1. In Telegram, open **@BotFather** and run `/newbot`
2. Pick a display name (e.g. `Pi VPS`) and a username (must end in `bot`, e.g. `pmpmt_pi_bot`)
3. BotFather replies with a token like `9150032924:AAH8...` — copy it
4. Optional but recommended: `/setjoingroups` → **Disable**, so strangers cannot add the bot to groups

- **Created:** a Telegram bot bound to the token; nothing on the VPS yet
- **Treat the token like a password:** it is enough to read and send messages as the bot

### Step 2. Verify the token with `getMe`

- **Who:** `pmpmt` on the VPS
- **Why:** a wrong token fails fast here instead of inside the bot logs
- **Pipeline place:** gate before writing files

```bash
curl -s "https://api.telegram.org/bot9150032924:REPLACE_WITH_YOUR_TOKEN/getMe"
```

- **Expect:** `{"ok":true,"result":{"id":...,"is_bot":true,"first_name":"...","username":"..."}}`
- **If `ok:false` with 401:** the token is wrong; get a new one from BotFather

### Step 3. Create the two directories

- **Who:** `pmpmt`
- **Why:** the bot code needs a home; systemd user units live under `~/.config/systemd/user`
- **Pipeline place:** before writing any file

```bash
mkdir -p "$HOME/telegram-bot" "$HOME/.config/systemd/user"
```

- **Dirs created:** `~/telegram-bot/`, `~/.config/systemd/user/`
- **Reason:** both are user-owned; no sudo is needed anywhere in this recipe except Step 11 (linger)

### Step 4. Create `~/telegram-bot/package.json`

- **Who:** `pmpmt`
- **Why:** marks the directory as an ES module project so `bot.js` can use `import`; `npm start` also works
- **Pipeline place:** before `bot.js`

```bash
cat > "$HOME/telegram-bot/package.json" <<'EOF'
{
  "name": "pi-telegram-bot",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "description": "Telegram bridge for the Pi coding agent (long polling, systemd service)",
  "scripts": {
    "start": "node bot.js"
  }
}
EOF
```

- **File created:** `~/telegram-bot/package.json`
- **Note the absence of `dependencies`:** the bot is deliberately dependency-free. It uses Node's built-in `fetch`, and imports the Pi SDK directly from the managed install (Step 5). There is never an `npm install` step, so nothing to audit, break, or update.

### Step 5. Create `~/telegram-bot/bot.js`

- **Who:** `pmpmt`
- **Why:** this single file is the whole bridge
- **Pipeline place:** the core of the recipe

```bash
cat > "$HOME/telegram-bot/bot.js" <<'EOF'
#!/usr/bin/env node
/**
 * pi-telegram-bot — Telegram <-> Pi coding agent bridge.
 *
 * Long-polls the Telegram Bot API and forwards authorized users' private
 * messages to a persistent Pi agent session (SDK). Assistant output is
 * streamed into Telegram with throttled message edits.
 *
 * Config (loaded from ~/.pi/agent/.env, then <bot-dir>/.env):
 *   TELEGRAM_BOT_TOKEN     (required)
 *   TELEGRAM_ALLOWED_IDS   comma-separated numeric user IDs (empty = setup mode)
 *   PI_CWD                 agent working directory (default: $HOME)
 *   PI_SESSION_DIR         agent session directory (default: ~/.pi/agent/telegram-sessions)
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const PI_AGENT_DIR = path.join(HOME, ".pi", "agent");

const log = (...args) => console.log(new Date().toISOString(), ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- env
function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile(path.join(PI_AGENT_DIR, ".env"));
loadEnvFile(path.join(BOT_DIR, ".env"));

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error("TELEGRAM_BOT_TOKEN is not set (checked ~/.pi/agent/.env and ~/telegram-bot/.env)");
  process.exit(1);
}
const ALLOWED = new Set(
  (process.env.TELEGRAM_ALLOWED_IDS ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0),
);
const CWD = process.env.PI_CWD || HOME;
const SESSION_DIR = process.env.PI_SESSION_DIR || path.join(PI_AGENT_DIR, "telegram-sessions");
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

// ---------------------------------------------------------------- pi sdk
// The pi package is ESM-only, so import its built entry directly.
async function loadPiSdk() {
  const version = readFileSync(path.join(PI_AGENT_DIR, "install", "current-version"), "utf8").trim();
  const entry = path.join(
    PI_AGENT_DIR,
    "install",
    "releases",
    version,
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
    "dist",
    "index.js",
  );
  return import(pathToFileURL(entry).href);
}
const { createAgentSession, SessionManager } = await loadPiSdk();

// ---------------------------------------------------------------- telegram api
async function tg(method, params = {}, { timeoutMs = 30_000 } = {}) {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Telegram ${method}: HTTP ${res.status} ${JSON.stringify(body).slice(0, 400)}`);
    err.status = res.status;
    err.retryAfter = body.parameters?.retry_after;
    throw err;
  }
  return body.result;
}

async function tgSafe(method, params = {}, opts) {
  try {
    return await tg(method, params, opts);
  } catch (e) {
    if (e.status === 429 && typeof e.retryAfter === "number") {
      const wait = Math.max(e.retryAfter, 2) * 1000;
      log(`Telegram rate limit (${method}), waiting ${wait} ms`);
      await sleep(wait);
      return tg(method, params, opts);
    }
    throw e;
  }
}

const tgSend = (chatId, text) =>
  tgSafe("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
const tgEdit = (chatId, messageId, text) =>
  tgSafe("editMessageText", { chat_id: chatId, message_id: messageId, text, disable_web_page_preview: true });
const tgTyping = (chatId) => tgSafe("sendChatAction", { chat_id: chatId, action: "typing" });

async function downloadPhoto(fileId) {
  const file = await tg("getFile", { file_id: fileId });
  const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`photo download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 20 * 1024 * 1024) throw new Error("photo too large (>20 MB)");
  return buf.toString("base64");
}

// ---------------------------------------------------------------- streamed reply
const MIN_EDIT_MS = 1200;
const MAX_EDITS = 80;
const MAX_REPLY_CHARS = 12000;
const CHUNK = 3900;

let reply = null; // { chatId, msgId, text, edits, lastEdit, timer, typingTimer }
let retrySnapshot = null;

function splitChunks(text) {
  const chunks = [];
  let rest = text;
  while (rest.length > 0) {
    if (rest.length <= CHUNK) {
      chunks.push(rest);
      break;
    }
    let cut = rest.lastIndexOf("\n", CHUNK);
    if (cut < CHUNK * 0.5) cut = CHUNK;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  return chunks;
}

function scheduleEdit() {
  if (!reply) return;
  clearTimeout(reply.timer);
  reply.timer = setTimeout(() => {
    if (!reply) return;
    const now = Date.now();
    if (now - reply.lastEdit < MIN_EDIT_MS) {
      scheduleEdit();
      return;
    }
    if (reply.edits >= MAX_EDITS) return;
    reply.edits++;
    reply.lastEdit = now;
    const text = reply.text.trim() || "…";
    tgEdit(reply.chatId, reply.msgId, text.slice(0, CHUNK)).catch((e) => log("edit failed:", e.message));
  }, MIN_EDIT_MS);
}

function appendReplyText(text) {
  if (!reply) return;
  reply.text += text;
  scheduleEdit();
}

function keepTyping() {
  if (!reply) return;
  tgTyping(reply.chatId).catch(() => {});
  reply.typingTimer = setTimeout(keepTyping, 4000);
}

async function startReply(chatId) {
  const sent = await tgSend(chatId, "🤔 …");
  reply = { chatId, msgId: sent.message_id, text: "", edits: 0, lastEdit: 0, timer: null, typingTimer: null };
  keepTyping();
  return reply;
}

async function finishReply() {
  const r = reply;
  reply = null;
  if (!r) return;
  clearTimeout(r.timer);
  clearTimeout(r.typingTimer);
  let text = r.text.trim() || "(no output)";
  let truncated = false;
  if (text.length > MAX_REPLY_CHARS) {
    text = text.slice(0, MAX_REPLY_CHARS);
    truncated = true;
  }
  const chunks = splitChunks(text);
  if (truncated) chunks.push("… (message truncated)");
  try {
    await tgEdit(r.chatId, r.msgId, chunks[0]);
    for (const extra of chunks.slice(1)) await tgSend(r.chatId, extra);
  } catch (e) {
    log("finalize error:", e.message);
    if (String(e.message).includes("message to edit not found")) {
      await tgSend(r.chatId, chunks[0]).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------- pi session
let session = null;

function bindSessionEvents() {
  session.subscribe((event) => {
    switch (event.type) {
      case "message_start":
        if (retrySnapshot !== null) {
          if (reply) reply.text = retrySnapshot;
          retrySnapshot = null;
        }
        break;
      case "message_update":
        if (event.assistantMessageEvent?.type === "text_delta") {
          appendReplyText(event.assistantMessageEvent.delta);
        }
        break;
      case "agent_end":
        if (event.willRetry && reply) retrySnapshot = reply.text;
        break;
      case "tool_execution_start":
        appendReplyText(`\n⚙️ ${event.toolName}\n`);
        break;
      case "agent_settled":
        log(`run settled (aborted=${event.aborted})`);
        finishReply().catch((e) => log("finishReply error:", e.message));
        break;
      default:
        break;
    }
  });
}

async function initSession({ fresh = false } = {}) {
  if (session) session.dispose();
  mkdirSync(SESSION_DIR, { recursive: true });
  const manager = fresh
    ? SessionManager.create(CWD, SESSION_DIR)
    : SessionManager.continueRecent(CWD, SESSION_DIR);
  ({ session } = await createAgentSession({ cwd: CWD, sessionManager: manager }));
  bindSessionEvents();
  log(`session ready: ${session.sessionId} (${session.sessionFile ?? "in-memory"})`);
}

// ---------------------------------------------------------------- message handling
function isAllowed(id) {
  return ALLOWED.has(id);
}

async function handleUnauthorized(chatId, userId) {
  log(`rejected message from unauthorized user ${userId}`);
  if (ALLOWED.size === 0) {
    await tgSend(
      chatId,
      `🔒 This bot is in setup mode.\nYour Telegram ID: ${userId}\n\nAdd it to TELEGRAM_ALLOWED_IDS in ~/.pi/agent/.env, then restart the service.`,
    ).catch(() => {});
  } else {
    await tgSend(chatId, `🔒 You are not authorized to use this bot.\nYour Telegram ID: ${userId}`).catch(
      () => {},
    );
  }
}

async function queueUserMessage(chatId, text, images, preview) {
  const previewText = (preview || text).trim();
  const short = previewText.length > 80 ? `${previewText.slice(0, 80)}…` : previewText;
  const busy = session.isStreaming;
  if (!busy && reply) await finishReply();
  if (!reply) {
    try {
      await startReply(chatId);
    } catch (e) {
      log("placeholder failed:", e.message);
    }
  } else if (busy) {
    appendReplyText(`\n\n── 📩 ${short} ──\n`);
  }
  try {
    await session.prompt(text, { images, streamingBehavior: "followUp" });
  } catch (e) {
    log("prompt failed:", e.message);
    await tgSend(chatId, `⚠️ ${e.message}`).catch(() => {});
    if (!session.isStreaming) await finishReply();
  }
}

async function handleCommand(chatId, text) {
  const [cmd] = text.split(/\s+/);
  switch (cmd.toLowerCase()) {
    case "/start":
    case "/help":
      await tgSend(
        chatId,
        [
          "🤖 Pi Telegram bridge",
          "",
          "Send a message and it goes to the Pi coding agent.",
          "Send a photo (optionally with a caption) to attach it.",
          "",
          "/new — start a fresh session",
          "/stop — abort the current run",
          "/status — session info",
          "/id — show your numeric Telegram ID",
        ].join("\n"),
      );
      return;
    case "/id":
      await tgSend(chatId, `Your Telegram ID: ${chatId}`);
      return;
    case "/stop":
      if (session.isStreaming) {
        await session.abort();
        await tgSend(chatId, "🛑 Aborted the current run.");
      } else {
        await tgSend(chatId, "Nothing is running.");
      }
      return;
    case "/new":
      if (session.isStreaming) await session.abort();
      await session.waitForIdle();
      await finishReply();
      await initSession({ fresh: true });
      await tgSend(chatId, "🆕 Started a fresh session.");
      return;
    case "/status": {
      const model = session.model;
      await tgSend(
        chatId,
        [
          `Session: ${session.sessionId.slice(0, 8)}…`,
          `Model: ${model?.id ?? "not selected"}`,
          `Streaming: ${session.isStreaming ? "yes" : "no"}`,
          `Tools: ${session.getActiveToolNames().join(", ") || "none"}`,
        ].join("\n"),
      );
      return;
    }
    default:
      // Unknown commands go to the agent.
      await queueUserMessage(chatId, text, [], text);
  }
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;
  if (msg.chat.type !== "private") return; // ignore groups/channels
  const userId = msg.from?.id;
  const text = (msg.text ?? msg.caption ?? "").trim();

  if (!isAllowed(userId)) {
    await handleUnauthorized(chatId, userId);
    return;
  }

  if (text.startsWith("/")) {
    await handleCommand(chatId, text);
    return;
  }

  const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
  if (!text && !hasPhoto) {
    await tgSend(chatId, "I can only process text messages and photos.");
    return;
  }

  let images = [];
  if (hasPhoto) {
    try {
      const largest = msg.photo[msg.photo.length - 1];
      images = [{ type: "image", data: await downloadPhoto(largest.file_id), mimeType: "image/jpeg" }];
    } catch (e) {
      log("photo download failed:", e.message);
      await tgSend(chatId, "⚠️ Could not download the photo from Telegram.");
      return;
    }
  }
  await queueUserMessage(chatId, text || "What do you see in this image?", images, text);
}

// ---------------------------------------------------------------- polling
const OFFSET_FILE = path.join(BOT_DIR, ".update-offset");

function loadOffset() {
  try {
    return Number(readFileSync(OFFSET_FILE, "utf8").trim()) || 0;
  } catch {
    return 0;
  }
}

function saveOffset(offset) {
  try {
    writeFileSync(OFFSET_FILE, String(offset));
  } catch {
    /* ignore */
  }
}

async function pollLoop() {
  let offset = loadOffset();
  for (;;) {
    let updates;
    try {
      updates = await tg(
        "getUpdates",
        { offset, timeout: 50, allowed_updates: ["message"] },
        { timeoutMs: 65_000 },
      );
    } catch (e) {
      if (e.status === 409) log("getUpdates conflict — another poller is active; continuing…");
      else log("getUpdates error:", e.message);
      await sleep(5000);
      continue;
    }
    for (const u of updates) {
      offset = Math.max(offset, u.update_id + 1);
      if (!u.message) continue;
      handleMessage(u.message).catch((e) => log("handleMessage error:", e.message));
    }
    saveOffset(offset);
  }
}

// ---------------------------------------------------------------- main
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("shutting down…");
  await finishReply().catch(() => {});
  try {
    session?.dispose();
  } catch {
    /* ignore */
  }
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

async function main() {
  await initSession();
  log(`allowed users: ${ALLOWED.size ? [...ALLOWED].join(",") : "(none — setup mode)"}`);
  if (ALLOWED.size > 0) {
    for (const id of ALLOWED) {
      await tgSend(id, "🤖 Pi Telegram bridge is online.").catch((e) =>
        log(`startup notify for ${id} failed: ${e.message}`),
      );
    }
  }
  await pollLoop();
}

main().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});
EOF
```

- **File created:** `~/telegram-bot/bot.js`
- **Why these design choices:**
  - **ESM-only SDK import** — Pi's package has no CommonJS export, so `require()` fails. The bot therefore imports `dist/index.js` by absolute path, and reads the active version from `~/.pi/agent/install/current-version` so `pi update` is picked up on the next restart without editing anything.
  - **`({ session } = await createAgentSession(...))`** — the SDK returns an object `{ session, extensionsResult, modelFallbackMessage }`, not the session itself. Assigning the whole result and then calling `.subscribe` fails with "not a function"; the parentheses-around-destructuring is required after the earlier `let session` declaration.
  - **`SessionManager.continueRecent(CWD, SESSION_DIR)`** — resumes the bot's last conversation after a restart; a dedicated session directory keeps the bot's transcript separate from interactive `pi` sessions.
  - **Long polling, not webhooks** — one `getUpdates` loop with `timeout: 50`; no inbound port, domain, or TLS. The 409 case logs and continues so a second accidental instance is harmless.
  - **Offset file** — Telegram re-delivers unacknowledged updates; persisting `update_id + 1` in `.update-offset` prevents replaying old messages after restarts.
  - **Streaming via edits** — a placeholder message is created, then `editMessageText` updates it as `text_delta` events arrive. Edits are throttled (1.2 s, max 80) and capped in size to stay clear of Telegram's flood limits; the 429 handler sleeps for `retry_after` when they still hit.
  - **4096-char limit** — final replies are split into ≤3900-char chunks on newline boundaries, and capped at 12000 chars so a huge agent output cannot spam the chat.
  - **Setup mode** — with an empty allowlist, the bot answers anyone with their numeric ID, which is how you learn your own ID without a third-party bot.
  - **Retry snapshot** — when the agent auto-retries a failed response (`agent_end` with `willRetry`), the accumulated text is rewound so the re-streamed tokens do not duplicate.

### Step 6. Create the systemd user unit

- **Who:** `pmpmt`
- **Why:** keeps the bot running, restarts it after crashes, and starts it at boot once linger is enabled
- **Pipeline place:** after `bot.js`, before the first start

```bash
cat > "$HOME/.config/systemd/user/pi-telegram-bot.service" <<'EOF'
[Unit]
Description=Telegram bridge for Pi coding agent
Documentation=file:///home/pmpmt/telegram-bot/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/pmpmt/telegram-bot
ExecStart=/home/pmpmt/.nvm/versions/node/v24.24.0/bin/node /home/pmpmt/telegram-bot/bot.js
Restart=always
RestartSec=5
TimeoutStopSec=30
# Security hardening
NoNewPrivileges=true

[Install]
WantedBy=default.target
EOF
```

- **File created:** `~/.config/systemd/user/pi-telegram-bot.service`
- **Why the absolute Node path:** systemd never sources `~/.bashrc` or `~/.profile`, so `ExecStart=node ...` would fail with "not found". Pin the full nvm path (same idea as the `pi-vps` launcher in the companion recipe). After a Node bump, update this line.
- **`After=network-online.target`:** the poll loop starts talking to Telegram immediately; start only once the network is up
- **No `Environment=` or `EnvironmentFile=`:** the bot parses `~/.pi/agent/.env` itself (see `loadEnvFile`), so secrets never appear in the unit file or in `systemctl show`

### Step 7. Put credentials in `~/.pi/agent/.env`

- **Who:** `pmpmt`
- **Why:** one secrets file shared by Pi and the bot; the bot loads it on every start
- **Pipeline place:** before the first test run

```bash
chmod 600 "$HOME/.pi/agent/.env"
cat >> "$HOME/.pi/agent/.env" <<'EOF'

TELEGRAM_BOT_TOKEN=9150032924:REPLACE_WITH_YOUR_TOKEN
TELEGRAM_ALLOWED_IDS=
EOF
```

- **File edited:** `~/.pi/agent/.env` (mode 600; already gitignored)
- **Why `TELEGRAM_ALLOWED_IDS` starts empty:** the bot enters setup mode and answers anyone with their numeric ID — this is how you obtain your ID in Step 9. It is also a safe default: the bot is useless to strangers until an ID is listed.
- **Optional overrides** (also read from this file):
  - `PI_CWD` — directory the agent works in (default `$HOME`)
  - `PI_SESSION_DIR` — where the bot keeps its conversations (default `~/.pi/agent/telegram-sessions`)

### Step 8. Test in the foreground

- **Who:** `pmpmt`
- **Why:** catches syntax errors, SDK import problems, and a bad token before systemd hides them in the journal
- **Pipeline place:** gate before enabling the service

```bash
cd "$HOME/telegram-bot"
node bot.js
```

- **Expect** within a few seconds:
  - `session ready: <id> (/home/pmpmt/.pi/agent/telegram-sessions/<timestamp>_<id>.jsonl)`
  - `allowed users: (none — setup mode)`
  - then silence — the process sits in the long-poll loop
- **Stop with:** `Ctrl-C`; it logs `shutting down…` and exits cleanly
- **Common failures and their meaning:**
  - `TELEGRAM_BOT_TOKEN is not set` → Step 7 not applied or file unreadable
  - `Cannot find package '@earendil-works/pi-coding-agent'` or a `ERR_PACKAGE_PATH_NOT_EXPORTED` error → the managed install is missing or the import path changed; check `cat ~/.pi/agent/install/current-version` and the directory it names
  - `TypeError: session.subscribe is not a function` → you assigned the whole `createAgentSession()` result; it must be destructured `({ session } = ...)` as in Step 5
  - Telegram 401 in the log → bad token; repeat Steps 1–2

### Step 9. Enable and start the service, then lock it to your ID

- **Who:** `pmpmt`
- **Why:** makes it always-on and supervised by systemd
- **Pipeline place:** after the foreground test

```bash
systemctl --user daemon-reload
systemctl --user enable --now pi-telegram-bot.service
systemctl --user status pi-telegram-bot
```

- **Expect:** `Active: active (running)` and the same `session ready` line in the journal
- **Files created by `enable`:** a symlink `~/.config/systemd/user/default.target.wants/pi-telegram-bot.service` → the unit

Now message the bot in Telegram (private chat, any text). The bot replies:

```
🔒 This bot is in setup mode.
Your Telegram ID: 6363173838
...
```

- **Why this works:** in a private chat, `chat.id` equals your user ID; the bot echoes it instead of processing the message while the allowlist is empty

Put that ID into the env file and restart:

```bash
sed -i 's/^TELEGRAM_ALLOWED_IDS=.*/TELEGRAM_ALLOWED_IDS=6363173838/' "$HOME/.pi/agent/.env"
systemctl --user restart pi-telegram-bot
```

- **Expect in `journalctl --user -u pi-telegram-bot -n 5`:** `allowed users: 6363173838`
- **Expect in Telegram:** a `🤖 Pi Telegram bridge is online.` message (only possible now, because you have chatted with the bot before)
- **From now on:** only that ID can talk to the agent; other users get `🔒 You are not authorized…`; group chats are ignored
- **Several users:** comma-separated list, e.g. `TELEGRAM_ALLOWED_IDS=6363173838,123456789`

### Step 10. Daily use from the phone

- **Who:** you, in Telegram
- **Why:** sanity check that the bridge is a real assistant, not just a running service

```text
/start          → usage list
hello           → forwarded to the agent; reply streams in as one message
send a photo    → attached to the agent as an image (caption becomes the prompt)
/status         → session, model, streaming state
/stop           → abort the current run
/new            → start a fresh session
/id             → echo your numeric ID
```

- **Messages while the agent is still working** are queued as follow-ups and appear in the same streamed reply under a `── 📩 … ──` divider
- **Tool activity** shows inline as `⚙️ bash`, `⚙️ read`, … so you can watch the agent work

### Step 11. Start at boot: enable linger

- **Who:** `pmpmt` via sudo (the only sudo command in this recipe)
- **Why:** systemd user services normally die when the user's last session (SSH) closes. Lingering keeps the user manager — and with it the bot — running from boot without any login
- **Pipeline place:** after the service is verified

```bash
sudo loginctl enable-linger pmpmt
loginctl show-user pmpmt | grep -i linger
```

- **Expect:** `Linger=yes`
- **After a reboot:** the bot starts automatically; check with `systemctl --user status pi-telegram-bot`
- **Do not skip this** just because the service looks fine while you are logged in — that impression lasts only until logout

### Step 12. Updates and maintenance later

- **Who:** `pmpmt`
- **Why:** Pi and Node update independently, and the bot must be restarted to pick up either
- **Pipeline place:** recurring, after the recipe is done

Update Pi:

```bash
pi update
systemctl --user restart pi-telegram-bot
```

- **Why the restart is needed:** a running Node process keeps the old SDK code in memory; the bot resolves the new release through `current-version` only when it starts again
- **Why no bot edit is needed:** the import path is `releases/<current-version>/node_modules/@earendil-works/pi-coding-agent/dist/index.js`, computed at startup

Update Node (when nvm installs a new directory, e.g. `v24.25.0`):

1. Edit `ExecStart` in `~/.config/systemd/user/pi-telegram-bot.service` to the new version directory
2. `systemctl --user daemon-reload && systemctl --user restart pi-telegram-bot`

- **Why:** the unit pins the absolute path; `nvm alias default` alone does not change it

Everyday commands:

```bash
systemctl --user status pi-telegram-bot        # health
journalctl --user -u pi-telegram-bot -f        # live logs
systemctl --user restart pi-telegram-bot       # after .env changes
```

### Step 13. What this pipeline leaves on disk

| Path | Created by | Why it exists | Pipeline place |
| --- | --- | --- | --- |
| `~/telegram-bot/bot.js` | Step 5 | the whole bridge | core of the recipe |
| `~/telegram-bot/package.json` | Step 4 | ESM marker + `npm start` | before `bot.js` |
| `~/telegram-bot/.update-offset` | bot, runtime | last consumed Telegram update | after first poll; gitignore it |
| `~/.config/systemd/user/pi-telegram-bot.service` | Step 6 | systemd unit | before first start |
| `~/.config/systemd/user/default.target.wants/pi-telegram-bot.service` | `systemctl --user enable` | boot/wanted symlink | Step 9 |
| `~/.pi/agent/.env` | Step 7 (edited) | token + allowlist | before first start |
| `~/.pi/agent/telegram-sessions/` | bot, runtime | bot's persistent conversations | first session, Step 8 |
| `~/.pi/agent/install/releases/<ver>/node_modules/@earendil-works/pi-coding-agent/` | Pi installer | SDK the bot imports | prerequisite, Step 0 |
| `~/.nvm/versions/node/v24.24.0/bin/node` | companion recipe | runtime the unit pins | prerequisite, Step 0 |

### Step 14. Do not do these

- Run the bot as `root` (sessions, SDK import, and `.env` all resolve from `$HOME`)
- Use `ExecStart=node ...` in the unit — systemd has no nvm PATH
- `npm install` anything in `~/telegram-bot` — the recipe is dependency-free by design
- Put the token in the systemd unit or in a tracked file — it stays in `~/.pi/agent/.env` (mode 600, gitignored)
- Use webhooks unless you actually need instant delivery — long polling needs no public endpoint
- Let the bot into groups — the code ignores group messages, but keep @BotFather's `joingroups` disabled too
- Edit `bot.js`'s constants (`MIN_EDIT_MS`, `MAX_EDITS`, `CHUNK`) to "make it faster" without expecting Telegram flood limits to tolerate it
- Expect `pi update` or a Node bump to affect the running bot without a service restart
- Forget `enable-linger` and then wonder why the bot is silent after you log out

---

## 3. How the bridge works, in one paragraph

`bot.js` starts, loads `~/.pi/agent/.env`, imports the Pi SDK from the managed install, and creates or resumes a persistent Pi session in `~/.pi/agent/telegram-sessions/`. It then loops on `getUpdates` (long polling). Each private message from an allowlisted ID is sent to the session with `session.prompt(...)`; a placeholder Telegram message is created and streamed token-by-token via `editMessageText` as the session emits `text_delta` events, with tool starts shown inline. When the session settles (`agent_settled`), the reply is finalized, split into ≤3900-char chunks, and truncated if enormous. systemd keeps the process alive, restarts it on crash, and — with linger enabled — starts it at boot.
