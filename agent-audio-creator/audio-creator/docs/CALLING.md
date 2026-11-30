# audio-creator: calling contract

For another agent (or the user) calling this one from the shell.

## Default call — render the palette

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/tone"
```

Renders `config/tone.config.py` to the path in its `OUTPUT` (`sounds/cue.wav`) and prints the
engine summary. **No chat turn, no model tokens** — `/tone` is a command.

## Speaking a phrase (`/say`)

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p '/say "Welcome, enter your password"'
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p '/say --voice pt_PT-tugão-medium "Introduza a palavra-passe"'
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p '/say --length-scale 1.3 --no-save "draft"'
```

Flags: `--voice`, `--length-scale`, `--out PATH` (exact path, not filed), `--no-save`,
`--espeak`. The clip lands in `~/.pi/artifacts/audio-creator/voices/` and is indexed with kind
`voices`; the receipt's last line is the registry's answer. No chat turn, no model tokens.

This path is independent of `~/.pi/agent/scripts/speech/speak.sh`, which stays the seam for the
agent's own spoken replies.

## What a render does to the registry

`/tone` writes a **new file per distinct sound** into the artifacts tree — `cue-8x300ms-2.637kHz.wav`,
with `-gap80ms`, `-step+2st`, `-rms9000`, `-nolimiter` only for non-default levers — and files the
result itself: the row lands in
`~/.pi/artifacts/audio-creator/index.sqlite` and the root `~/.pi/artifacts/index.sqlite`, with a
description built from the engine summary and tags `auto,tone`. The receipt's last line is the
registry's answer:

- `saved:` / `registered:` — new row
- `updated:` — same output path, new sound; the row follows the file
- `= duplicate: …` — identical sound already indexed; nothing added
- no line — `--no-save`, or an `--out` path outside the artifacts tree

## Change values, then render (one call)

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/tone --set REPEAT=2 --set GAP_MS=80"
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/tone --set PITCH_KHZ=3.1 --no-render"
```

`--set KEY=value` writes the palette (previous file kept as `config/tone.config.py.bak`) and
renders in the same call unless `--no-render` is given. Several `--set` flags may be chained.
Unknown levers fail loudly with the list of valid ones.

## Render once without saving

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/tone --pitch-khz 3.1 --repeat 1 --out /tmp/one.wav"
```

Flags: `--pitch-khz` `--step` `--duration` `--repeat` `--gap` `--rms` `--out` `--config`.
A bare argument is also the output path. `--show` prints the palette; `--help` prints the levers.

## Chat turn — for anything the flags do not cover

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "<task in plain language>"
```

Gives the agent read, bash, edit, write, find, grep — needed when the request means editing
`PARTIALS` by hand or comparing several renders.

## What it will not do (yet)

Synthesized voices, speech, note sequences and music are phase two and do not exist. A request
for them is answered with that fact, not with a substitute sound.

## Output

The engine's summary line is the receipt: `<path>: <duration>s  pitch=<kHz> (<Hz>)  dur=<ms>
repeat=<n> gap=<ms>  step=<semitones>` and a second line with `peak`, `rms`, `drive`,
`limiter`, `partials`, `clipped`. Non-zero exit means nothing was written.

## Reading a file from a call

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/ask <question>"
```

One provider call through Pi's model registry, recorded in the local SQLite ledger, no chat
turn. Use it only for text questions; it cannot render audio.
