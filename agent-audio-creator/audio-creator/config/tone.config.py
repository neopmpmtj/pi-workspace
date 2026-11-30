"""Audio palette for pi-audio-creator — the file its `/tone` command reads.

This is a normal `make-tone-ding` config: every line you write here overrides the
generator's built-in default, and every line you omit keeps that default. So the
short version below is not a limitation — it is the honest list of what this
agent currently changes.

Full documented lever list (ranges + examples for each):
  ~/.pi/apps-scripts/make-tone-ding/make-tone-ding.config.py

Levers, in one line each:
  PITCH_KHZ              fundamental in kilohertz (2.637 = 2637 Hz = E7)
  PITCH_STEP_SEMITONES   per-strike pitch offset; 4.0 = rising dings
  DURATION_MS            span of one ding, tail included
  REPEAT / GAP_MS        how many dings, and the silence between them
  PARTIALS               [(ratio, amplitude, decay_ms), ...] timbre
  MAIN_TAU_MS            blunt global roll-off; 800 = off
  ATTACK_MS              strike crispness (0 clicks, 3 crisp, 20 a swell)
  RELEASE_MS             end fade, stops the file clicking
  TARGET_RMS             loudness in 16-bit sample units (5700 = shipped cue)
  LIMITER/KNEE/CEILING   soft limiter that trades crest for loudness
  SAMPLE_RATE            44100 or 48000

Edit by hand and run `/tone`, or from another agent:
`/tone --set PITCH_KHZ=3.1 --set REPEAT=2` (saves here, then renders).
"""

# Where this agent writes, and how the file is named. Relative paths resolve
# against the launch directory, so keep it absolute.
OUTPUT = "/home/pmpmt/.pi/artifacts/audio-creator/tones-and-sounds/cue.wav"

# DERIVED_NAME = True names every render after its own settings instead of
# overwriting OUTPUT: cue-8x300ms-2.637kHz.wav, plus -gap80ms / -step+4st /
# -rms9000 / -nolimiter only when they differ from the defaults. Never lose an
# older sound; identical bytes land on the same name and are refused as a
# duplicate by the artifacts index.
DERIVED_NAME = True

# --- sound design -----------------------------------------------------------
PITCH_KHZ = 5.274
DURATION_MS = 300.0  # short ring, not a gong
REPEAT = 3
GAP_MS = 50.0  # 50 ms of silence so each strike is heard separately

# --- level ------------------------------------------------------------------
TARGET_RMS = 5700  # the loudness the shipped cue settled on
