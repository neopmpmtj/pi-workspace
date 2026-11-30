# audio-creator: calling contract

For another agent (or the user) calling this one from the shell.

## Default call — render the palette

```bash
cd ~/.pi/agent-audio-creator/audio-creator && pi-audio-creator -p "/tone"
```

Renders `config/tone.config.py` to the path in its `OUTPUT` (`sounds/cue.wav`) and prints the
engine summary. **No chat turn, no model tokens** — `/tone` is a command.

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
