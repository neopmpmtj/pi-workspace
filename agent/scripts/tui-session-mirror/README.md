# tui-session-mirror

Copies one running pi session to an identical JSONL file, then appends only new bytes on later runs.

The copy keeps the session's own folder and filename. A file at

`agent/sessions/--home-pmpmt-.pi-agent--/<timestamp>_<uuid>.jsonl`

is written to

`<out_dir>/--home-pmpmt-.pi-agent--/<timestamp>_<uuid>.jsonl`

The default directory is `~/.pi/agent/agent-sessions-mirror`, resolved from the home directory when the script runs. `TUI_SESSION_MIRROR_OUT_DIR` replaces that default. `--out` replaces it for one run. The tracked `config.json` does not hold a machine path. This script does not talk to Drive.

```bash
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --session-id <uuid> --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --list
```

No flags means `--live`: the newest session whose header `cwd` matches `--cwd` (default `$PWD`). An unknown id exits with `[FAIL]`.

`.state.json` in `out_dir` stores the byte offset. A second run with nothing new leaves the mirror file unchanged. The bytes are the session file, including the system prompt, thinking, tool results, and hidden custom messages.

`mirror_append` is the same byte copy for a later gitignored file. Session state keys are `session:<uuid>`.

```bash
python3 -m unittest discover -s ~/.pi/agent/scripts/tui-session-mirror/tests -p 'test_*.py'
```
