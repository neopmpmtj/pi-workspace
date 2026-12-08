# TUI session mirror — the plan

**Status: planned, not built** (agreed 2026-12-08). The script does not exist yet; this file is
the plan it will be built from.

## What it is

A module that copies a **running TUI pi session** into a readable log file on disk, so the
session can be read later without reopening the TUI, scrolling the terminal, or parsing the raw
JSONL. It is **not a daemon**: nothing runs in the background, nothing watches. It is called when
the mirror is wanted — by hand, or by anything that imports the function.

## Where things live

Standalone: everything this tool owns sits in its own folder. No runbook, no shared helper, nothing
outside `agent/scripts/tui-session-mirror/` — and the output it produces, which lives at the top
level of the agent home under `agent/mirror/`, not under `logs/`.

| Thing | Path | Tracked in git? |
| --- | --- | --- |
| The module / CLI | `agent/scripts/tui-session-mirror/tui_session_mirror.py` | yes — it is code, and it must exist on both hosts |
| Its tests | `agent/scripts/tui-session-mirror/test_tui_session_mirror.py` | yes |
| This plan | `agent/scripts/tui-session-mirror/PLAN.md` | yes |
| Its README (usage, once built) | `agent/scripts/tui-session-mirror/README.md` | yes |
| Incremental state | `agent/mirror/.state.json` | no — per-host state |
| The mirrored transcripts | `agent/mirror/<YYYY-MM-DD>_<short-id>.md` | no — per-host state |

The ignore rule already exists: `agent/mirror/` sits in the **PER-HOST STATE** group of
`~/.pi/.gitignore` (next to `**/sessions/` and `**/logs/`), added 2026-12-08 while this was still a
plan. Keep it there: a mirror accidentally pushed makes the next pull collide on both hosts.

The source of truth stays pi's own session file
(`agent/sessions/<encoded-cwd>/<ts>_<uuid>.jsonl`); the mirror is a derived, disposable view.
Deleting `agent/mirror/` costs nothing and loses no history.

## Why a module and not a script

The caller decides *when*. The same function serves:

- a one-off catch-up (`--live` → newest session, append what is new),
- a named older session (`--session-id <uuid>`),
- a future extension or cron job importing `mirror_session()` and doing nothing else.

## Design

**Public function**

```python
mirror_session(session_id: str | None = None, *, out_dir: Path = AGENT_HOME / "mirror",
               with_tool_output: bool = False, cwd: str | None = None) -> dict
# -> {"session": uuid, "path": out_path, "appended": int, "offset": int, "total": int}
```

`AGENT_HOME` defaults to `~/.pi/agent` (`PI_CODING_AGENT_DIR` wins when set), so the same code runs
unchanged on the VPS. Default `out_dir` is `agent/mirror/` — the top level of the agent home, one
folder, no `logs/` in the path.

No global state, no side effects beyond writing the log and the state file. Passing `out_dir`
redirects everything (used by tests).

**Finding the session** — reuse the lookup `get-last-session-id` already uses:
`<agent-home>/sessions/<encoded-cwd>` → confirm the header's `cwd` → newest `.jsonl`. Never scan
for content; never guess when the header disagrees. A session id that does not resolve is an
error, not an empty mirror.

**Incremental appends** — `.state.json` maps `session_id -> {offset, path}`. Each call reads from
`offset` to EOF, renders only those lines, appends them, writes the new offset. Byte offset, not
line count: partial writes mid-call are then impossible to duplicate. A truncation or a size
mismatch (offset > file size) resets that session's entry and rebuilds its log from zero,
stating so in the next call's return value (`"appended"` equals the whole file).

**Rendering** — one Markdown block per message:

- `message` lines: role heading (`Pedro` / `agent`), timestamp, text; assistant thinking and
  reasoning omitted.
- `custom_message` (extension-injected blocks) included as an indented, clearly marked block —
  they are part of what the session saw.
- tool calls: one line each (`→ read /path`, `→ bash "cmd (truncated)"`); tool *results* omitted
  unless `with_tool_output=True`, then fenced and capped (default 2000 chars, named in the
  footer).
- `session`, `model_change`, `thinking_level_change`: one line each in a header block at the top
  of the log (written only when the log is created).
- A footer line per call: `— mirrored to <offset> at <time> (+N messages)`.

**CLI** (same file, `__main__` block):

```
tui-session-mirror.py [--session-id UUID] [--live] [--out DIR]
                      [--with-tool-output] [--cwd PATH] [--json] [--list]
```

`--json` prints only the return dict (for module callers and future automation); `--list` shows
mirrored sessions next to their log path and how far behind each one is, and writes nothing.
Default with no flags: `--live`.

## How it will be called

Not wired to anything yet — that is deliberate. Candidate callers, each a one-line addition only
when wanted: a `/mirror` extension command, a cron `agentTurn` step, or the pre-shutdown
`auto-sync` path. Until then: run it by hand at the end of a long session.

## Non-goals

- Not a live viewer (that was the rejected option — for live watching use a second terminal).
- Not a sync channel between hosts: the mirror is local to whichever host runs it.
- Not a replacement for pi's session files, and it never writes into `sessions/`.
- No redaction pass: it copies what the session holds. Secrets appear in the log only if they
  appeared in the session.

## Build checklist

1. Write `agent/scripts/tui-session-mirror/tui_session_mirror.py` (module + CLI as above).
2. Write `agent/scripts/tui-session-mirror/test_tui_session_mirror.py` (`python3 -m unittest`, no
   network, fixtures = two small JSONL session files).
2. Register it in `docs/SCRIPTS.md` §2 with the one-line description (folder row, beside
   `get-last-session-id/`, `speech/`, `wakeword/`, `gpu/`).
3. Run it twice on this session — the second call must append 0 and print the same path; a
   third after one more exchange must append exactly the new messages.
4. Trim `.state.json` handling: delete the state file → the log rebuilds; delete the log, keep the
   state → the next call states the rebuild instead of silently writing a fragment.
5. Record the outcome in this runbook (change **Status** to *built*, add the proof path).

## Verification commands

```bash
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json   # appended: 0
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --list
python3 -m unittest discover -s ~/.pi/agent/scripts/tui-session-mirror -p 'test_*.py'
```
