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
