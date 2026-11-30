# Artifacts registry — filing and finding everything we make

One tree holds every produced file, and two SQLite indexes answer "what is this?" without
reading documentation. Built 2026-11-30.

## Layout

```
~/.pi/artifacts/
  index.sqlite                     every artifact, every agent + an `agents` summary table
  <agent>/
    index.sqlite                   only that agent's rows
    tones-and-sounds/ images/ videos/ documents/ other/
```

`~/.pi/artifacts/` is gitignored: thousands of media files and live SQLite are per-host state.
A render made over Telegram lives on the VPS; only this runbook is tracked.

## The two commands

| Command | Where | Does |
| --- | --- | --- |
| `/save-artifact <file> --description "…"` | COS and audio-creator | moves the file into `<agent>/<kind>/` and indexes it |
| `/artifacts [--search T] [--agent A] [--kind K] [--limit N] [--agents] [--json]` | same | queries the root index |

Flags: `--kind` (inferred from the extension otherwise), `--tags a,b`, `--copy` (keep the
original), `--agent` (defaults to the caller: `cos`, or the sibling's own name).

Rules the implementation enforces:

- A file **already inside** the tree is registered, not moved — that is how a render that writes
  straight into `artifacts/` gets indexed.
- The same content filed twice **for one agent** is refused as a duplicate; another agent may
  file the same bytes.
- `--description` is mandatory. It is the sentence a future search finds. Metadata does not
  replace it.
- `probe` is one line of measured fact: WAV → duration/rate/channels/bit depth; other media →
  `ffprobe` codec/dimensions; anything else → `unprobed · <bytes>`.

## Implementation

- Registry and CLI: `agent/scripts/artifacts.ts` (`node --experimental-strip-types`). One
  implementation, called by every agent's slash command, so the rules cannot drift.
- COS surface: `agent/extensions/artifacts.ts` — `/save-artifact`, `/artifacts`, and the
  `save_artifact` / `find_artifacts` tools for chat turns.
- audio-creator surface: `agent-audio-creator/audio-creator/extensions/artifacts/index.ts` —
  the same two commands plus `save_artifact`.
- Tests: `agent/test/artifacts.test.ts` (7 cases, throwaway roots, the real tree untouched).

## Schema

`artifacts(id, agent, kind, filename, path, bytes, sha256, created_at, description, tags, probe)`
with indexes on `(agent, kind)` and `sha256`; `agents(agent, path, count, bytes, last_write)` in
the root index only.

## Use it directly from bash

```bash
cd ~/.pi/agent && node --experimental-strip-types scripts/artifacts.ts save /tmp/x.wav --description "…"
cd ~/.pi/agent && node --experimental-strip-types scripts/artifacts.ts list --search bell --limit 5
cd ~/.pi/agent && node --experimental-strip-types scripts/artifacts.ts agents
```

Override the tree with `PI_ARTIFACTS_DIR` (the tests do); override the recorded agent with
`PI_ARTIFACT_AGENT`.

## Adding an agent to the registry

Its extension needs `/save-artifact` and `/artifacts` wired to the same CLI — copy the audio-creator
extension and change the `customType` prefix. Do not write a second registry, and do not write
rows by hand: `save` is the only writer.

## Sensible next steps (not built)

- Sizes will grow; `artifacts agents` is the first thing to check before adding media.
- An `/artifacts --prune` for missing files (the row points at a deleted file) — do not
  implement by hand first, add a `verify` subcommand when the first dead row appears.
