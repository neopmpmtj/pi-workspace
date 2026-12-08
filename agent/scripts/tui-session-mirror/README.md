# tui-session-mirror

Copies one running pi session to an identical JSONL file, then appends only new bytes on later runs. An optional second sink uploads that same JSONL through `gog`. The token is already on this host (`GOG_ACCOUNT`).

The CLI is on demand. COS also runs it after each final printed answer via `agent/extensions/tui-session-mirror.ts` (`turn_end`, no tools, `--live --json --drive`). Drive failures retry three times in the script, then wait for the next final answer. They stay off the TUI (`agent/logs/tui-session-mirror.log`).

The copy keeps the session's own folder and filename. A file at

`agent/sessions/--home-pmpmt-.pi-agent--/<timestamp>_<uuid>.jsonl`

is written to

`<out_dir>/--home-pmpmt-.pi-agent--/<timestamp>_<uuid>.jsonl`

and, when Drive is on, to My Drive `root/agent-sessions-mirror/--home-pmpmt-.pi-agent--/<timestamp>_<uuid>.jsonl`.

The default local directory is `~/.pi/agent/agent-sessions-mirror`, resolved from the home directory when the script runs. `TUI_SESSION_MIRROR_OUT_DIR` replaces that default. `--out` replaces it for one run. The tracked `config.json` does not hold a machine path. `config.sample.json` shows the full shape; the script reads `config.json` only.

Local is on unless `--no-local` or `TUI_SESSION_MIRROR_LOCAL=0`. Drive is off unless `--drive` or `TUI_SESSION_MIRROR_DRIVE=1`. Both off exits `[FAIL]`. `--drive-folder` sets the Drive folder under My Drive root (default `agent-sessions-mirror`). `TUI_SESSION_MIRROR_DRIVE_FOLDER` and `tuiSessionMirrorDrive.folderName` set the same value. A leading `root/` is the Drive root.

Per host (2026-12-08): both machines share the agent home `/home/pmpmt/.pi/agent`, so sessions and
mirrors land under the same folder names. Each launcher therefore exports
`TUI_SESSION_MIRROR_DRIVE_FOLDER` — `root/agent-sessions-mirror/laptop` in `~/.local/bin/pi`,
`root/agent-sessions-mirror/vps` in `~/.local/bin/pi-cos-orchestrator-agent` — so Drive keeps the
two hosts apart. Launchers live outside the repo, so this does not create per-host drift in git.
Sessions mirrored before that date keep their stored Drive file id and stay where they are; only
new sessions go to the host subfolder. Local copies are unchanged (`~/.pi/agent/agent-sessions-mirror`).

## Drive request cost

The folder and file ids are cached in `.state.json` (`_drive.folders`, `driveVerifiedAt`) and trusted
for `TUI_SESSION_MIRROR_DRIVE_VERIFY_S` seconds, default 1800. On that basis one completed turn is:

- **1 request** — an upload with `--replace` on the stored file id, when the session grew.
- **0 requests** — nothing new and the ids were verified inside the window.
- **2–4 requests** — the cache expired, or any cached id failed: the tree is then re-found from the
  Drive root (the same path that recreates a deleted folder or file) and verified again.

Set `TUI_SESSION_MIRROR_DRIVE_VERIFY_S=0` to verify on every run (more requests, deletion noticed at
once). Retries are 3; each retry also drops the cache, so a deleted Drive folder comes back on the
next attempt instead of waiting for the window.


```bash
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --session-id <uuid> --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --drive --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --no-local --drive --drive-folder root/backups/tui --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --list
```

No flags means `--live`: the newest session whose header `cwd` matches `--cwd` (default `$PWD`). An unknown id exits with `[FAIL]`. Missing `GOG_ACCOUNT`, or a non-zero `gog` exit after three tries, is `[FAIL]`. The script never prompts and never starts a login.

`.state.json` in `out_dir` stores the byte offset and, when Drive ran, the folder and file ids. A second run with nothing new leaves the mirror file unchanged and does not call `gog`. Later Drive writes use `--replace` so the file id stays the same. The bytes are the session file, including the system prompt, thinking, tool results, and hidden custom messages.

`mirror_append` is the same byte copy for a later gitignored file. Session state keys are `session:<uuid>`.

```bash
python3 -m unittest discover -s ~/.pi/agent/scripts/tui-session-mirror/tests -p 'test_*.py'
```
