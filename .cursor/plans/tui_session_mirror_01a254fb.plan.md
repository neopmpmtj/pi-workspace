---
name: TUI session mirror
overview: "An agent script that copies a running TUI pi session into a readable Markdown file on disk, incrementally, so a long session can be read later or picked up in a new session. Called on demand — no daemon, no timer. Destination is an absolute path in the script's config, overridable per run. Code lives in agent/scripts, not apps-scripts."
todos:
  - id: plan-home
    content: Keep this plan in ~/.pi/.cursor/plans. The old draft file in agent/scripts/tui-session-mirror/ is gone; that folder is now the script home
    status: completed
  - id: project-folder
    content: Create ~/.pi/agent/scripts/tui-session-mirror/ with README.md and config.json (absolute out_dir /home/pmpmt/.pi/agent/agent-sessions-mirror, with_tool_output false) — no project .gitignore, no code yet
    status: completed
  - id: module
    content: Write tui_session_mirror.py — resolve session (uuid or newest), read from the stored byte offset, render Markdown, append, replace the state file atomically
    status: completed
  - id: cli
    content: Add the CLI on the same file — --live, --session-id, --out, --with-tool-output, --list, --json; no flags means --live
    status: completed
  - id: tests
    content: Two fixture sessions; proves a second call does not duplicate, a shortened file rebuilds, an unknown id fails loudly
    status: completed
  - id: register
    content: Add one row to docs/SCRIPTS.md section 2 (agent/scripts), beside get-last-session-id, and confirm check-registers.sh is green
    status: completed
  - id: prove
    content: Mirror this session, open the file, compare its message count with the raw JSONL; confirm git status shows the project tracked and no mirror file staged
    status: completed
isProject: false
---

# TUI session mirror

**Status: built** (2026-12-08). The script is `agent/scripts/tui-session-mirror/tui_session_mirror.py`.
Live proof: `agent/agent-sessions-mirror/2026-12-08_01a254fb.md` — 34 Pedro headings and 33 agent headings,
matching the session file. A second run appended 0. `check-registers.sh` was OK.

## What it is

A module that copies a **running TUI pi session** into a readable log file on disk, so the session
can be read later without reopening the TUI, scrolling the terminal, or parsing raw JSONL. It is
**not a daemon**: nothing runs in the background, nothing watches. It is called when the mirror is
wanted — by hand with its CLI, or by anything that imports the function.

## Decisions taken (2026-12-08, with Pedro)

- **Home for plans:** `~/.pi/.cursor/plans/`, existing convention, front matter with a status per
  step. No new plans folder, no migration of the nine historical plans.
- **The script:** `~/.pi/agent/scripts/tui-session-mirror/` — own README, own tests, tracked with
  the tree so both hosts get the same code. Same folder shape as `get-last-session-id`. No project
  `.gitignore`: the repo already ignores `__pycache__/`, and only `apps-scripts/` projects keep
  their own. Moved here from `apps-scripts` on 2026-12-08.
- **Destination:** an absolute path in the script's `config.json`; `--out` overrides it for a single
  run. Plain path, no named targets. Development uses the local directory. Production points the
  same `out_dir` at Pedro's Google Drive. No Drive client and no database in this build. A future
  caller runs the mirror on its own thread so Drive latency stays off the TUI turn.
- **Shape:** one module that is importable *and* has a CLI. Importable costs nothing once the file
  exists and keeps cron, an extension and the tests on one seam.
- **Scope:** MVP, this laptop only, sessions only. No host portability work, no timers, no web
  surface, no redaction. The append core (offset, complete lines, atomic state, `out_dir`) stays
  separate from session rendering so a later source can reuse it. Next candidate, not this build:
  `decision-nodes/reminder/reminders.jsonl`, the per-host file ignored at `.gitignore` lines
  133–134. Each later file gets its own renderer. There is no mode that mirrors every gitignored
  path.
- **Security constraints (self-imposed, accepted):** writes confined to the configured `out_dir`
  (tests may use the temp dir), atomic state-file replace so a killed run cannot corrupt offsets,
  filenames derived from the session uuid only, no shell execution anywhere.
- **Unanswered questions get a recommendation** — the rule Pedro set this session; applied in each
  step below rather than left as an open question.

## Where things live

| Thing | Path | Tracked in git? |
| --- | --- | --- |
| This plan | `.cursor/plans/tui_session_mirror_01a254fb.plan.md` | yes |
| The script | `~/.pi/agent/scripts/tui-session-mirror/` (`README.md`, `config.json`, module, tests) | yes |
| Incremental state | `agent/agent-sessions-mirror/.state.json` — from `config.json` `out_dir` | no — per-host state |
| The mirrored transcripts | `agent/agent-sessions-mirror/<YYYY-MM-DD>_<short-id>.md` | no — per-host state |

The ignore rule already exists: `agent/agent-sessions-mirror/` sits in the **PER-HOST STATE** group of
`~/.pi/.gitignore`, beside `**/sessions/` and `**/logs/` (added 2026-12-08 while this was still a
plan). Keep it there — a mirror accidentally pushed makes the next pull collide on both hosts.

The source of truth stays pi's own session file
(`agent/sessions/<encoded-cwd>/<ts>_<uuid>.jsonl`); the mirror is a derived, disposable view.
Deleting `agent/agent-sessions-mirror/` costs nothing and loses no history.

## Design

**Public function**

```
mirror_session(session_id=None, *, out_dir=None, with_tool_output=False, cwd=None) -> dict
    returns {session, path, appended, offset, total}
```

`out_dir` defaults to `out_dir` from `config.json`; passing it redirects everything (used by tests).
No global state, no side effects beyond writing the transcript and the state file.

**Finding the session** — reuse the lookup `agent/scripts/get-last-session-id` already uses:
`<agent-home>/sessions/<encoded-cwd>` → confirm the header's `cwd` → newest `.jsonl`. Never scan for
content; never guess when the header disagrees. A session id that does not resolve is an error, not
an empty mirror.

**Incremental appends** — `.state.json` maps `session_id -> {offset, path}`. Each call reads from
`offset` to EOF, renders only those lines, appends them, writes the new offset. Byte offset, not
line count: partial writes mid-call are then impossible to duplicate. A truncation or a size
mismatch (offset greater than the file size) resets that session's entry and rebuilds its log from
zero, saying so in the return value.

**Rendering** — one Markdown block per message:

- `message` lines: role heading (`Pedro` / `agent`), timestamp, text; assistant thinking and
  reasoning omitted.
- `custom_message` (extension-injected blocks): included only when `display` is true, as an indented,
  clearly marked block. `display: false` is skipped (path, URL, and email checks).
- tool calls: one line each; tool *results* omitted unless `with_tool_output` is on, then fenced and
  capped (2000 chars, named in the footer).
- `session`, `model_change`, `thinking_level_change`: one line each in a header block at the top of
  the log, written only when the log is created.
- A footer line only when this call appended blocks: mirrored to offset N at time T, plus how many
  messages were added. A run with nothing new leaves the Markdown file untouched. The state offset
  still advances past skipped lines.

**CLI** on the same file: `--live` (default), `--session-id`, `--out`, `--with-tool-output`, `--cwd`,
`--list` (shows mirrored sessions, their path and how far behind, writes nothing), `--json` (prints
only the return dict).

**Config** — `config.json` beside the module, tracked: `out_dir` (absolute), `with_tool_output`.
One place to switch the destination; the CLI flag wins for one run.

## How it will be called

Not wired to anything yet — deliberate. Candidate callers, each a one-line addition only when
wanted: a `/mirror` extension command, a cron agent turn, or the pre-shutdown `auto-sync` path.
Until then: run it by hand at the end of a long session, or from a new session to catch up.

## Non-goals

- Not a live viewer — for live watching, use a second terminal.
- Not a sync channel between hosts. The file is written to `out_dir` on the host that runs the
  script. In production that directory is a Google Drive path; this script does not upload, sync,
  or talk to the Drive API.
- Not a replacement for pi's session files, and it never writes into `sessions/`.
- No redaction pass: it copies what the session holds.

## Build steps

1. Create the script folder: README, `config.json` with the absolute `out_dir` and
   `with_tool_output: false`. **Proof:** those files listed, no code.
2. Write the module. **Proof:** first run writes a transcript; second run appends zero and prints the
   same path.
3. Add the CLI. **Proof:** `--list` shows the mirrored session and how far behind it is.
4. Write the tests. **Proof:** `python3 -m unittest` green, count printed.
5. Register the script in `docs/SCRIPTS.md` section 2, beside `get-last-session-id`. **Proof:** `check-registers.sh` OK.
6. Prove on this session: mirror it, open the file, compare its message count with the raw JSONL.
   **Proof:** the path, plus `git status` showing the project tracked and no mirror file staged.

## Verification commands

```
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json   # appended 0
python3 ~/.pi/agent/scripts/tui-session-mirror/tui_session_mirror.py --list
python3 -m unittest discover -s ~/.pi/agent/scripts/tui-session-mirror/tests -p 'test_*.py'
```

## Open gaps

- A resumed session that changes model or thinking level mid-run: already covered by the header
  events, nobody asked for more.
- `/save-artifact` does not file a mirror (Pedro, 2026-12-08). Mirrors stay disposable.
- If `out_dir` points at a path that does not exist, the module creates it and says so — a silently
  created tree was judged worse than a failure only if creation fails.
- The production Google Drive path is a later edit of `out_dir`. This build ships the local path.
- `decision-nodes/reminder/reminders.jsonl` is the next gitignored file for this same append core.
  Not built here. Its lines are reminder ops, so it needs its own renderer and the state key
  `reminders`. Session state keys are `session:<uuid>` so the two can share `.state.json`.
