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

## When things get filed (standing policy, user rule 2026-11-30)

- **On demand only.** Nothing is saved to the tree unless the user asks ("save this to
  artifacts"). The one exception is **audio-creator**, whose `/tone` files every render of its
  palette automatically.
- **COS files on a sibling's behalf.** When the user says "save this" about output from
  web-master, an image-gen render, a Drive export, and so on, COS runs
  `/save-artifact <file> --agent <sibling> --description "…"` so the row lands in that
  sibling's folder. No per-sibling command is needed for that path.
- **audio-creator auto-save, one file per sound.** `/tone` renders into the artifacts tree under a
  name derived from the render (`cue-8x300ms-2.637kHz.wav`; `-gap80ms`, `-step+2st`, `-rms9000`,
  `-nolimiter` appear only when they differ from the defaults, and a name already holding
  different bytes gets `-2`, `-3`). Nothing is overwritten, so every sound ever made stays at
  hand. Then it is registered with a description built from the engine summary: `4 dings at 2.637 kHz, 300 ms each, 50 ms gap,
  1.350 s total, RMS 5374, peak -0.8 dBFS (engine: 2637 Hz fundamental)`, tags `auto,tone`.
  - Re-rendering the **same** sound is refused as a duplicate — the index does not grow.
  - `updated:` is reserved for a *fixed* output path (a palette with `DERIVED_NAME = False`)
    that is re-rendered with new content: the row follows the file instead of crashing on the
    UNIQUE path or keeping a stale description.
  - `--no-save` renders without filing (the index then describes the previous file — re-render
    normally to restore it). `--out <path outside the tree>` is an experiment and is never filed.

## Spoken phrases: kind `voices`

`audio-creator` also synthesizes short speech clips for app playback (`/say "Welcome, enter your
password"`), filed with kind `voices` in `~/.pi/artifacts/audio-creator/voices/`.

- Engine `scripts/say.py` (piper; `en_US-lessac-medium`, `pt_PT-tugão-medium`), levers in
  `config/voice.config.py` (voice, rate, noise scales, loudnorm, sample rate, char limit).
- Name: `voice-<first words>-<voice>-<rate>-<hash>.wav` — same text and settings reuse the name
  (the row updates), a different phrase or settings gets its own file.
- 22.05 kHz mono, −16 LUFS. espeak is the coded fallback; `espeak-ng` is not installed on the
  laptop, so piper is the only engine in practice.
- **This is not the agent's speech.** `~/.pi/agent/scripts/speech/speak.sh` remains the one seam
  for replies; `/say` never calls it and `speak.sh` was not modified when this was added.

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
