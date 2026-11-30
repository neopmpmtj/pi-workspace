"""Sound settings for make-tone-ding.py — edit these, then run the script.

Every value below is a lever that changes the generated WAV. Each one is
documented with the value it holds, what it does, sensible ranges, and an
example you can paste. This file is optional: delete it (or a single line) and
the script falls back to the same defaults hard-coded in make-tone-ding.py,
which reproduce the current cue byte-for-byte.

Run:        make-tone-ding                (uses this file, writes OUTPUT)
            make-tone-ding --out /tmp/x.wav --pitch-khz 3.1
            make-tone-ding --config /path/to/other.config.py

CLI flags beat this file; this file beats the script's built-in defaults.
"""

# ---------------------------------------------------------------------------
# PITCH — the fundamental. Everything else is measured against it.
# ---------------------------------------------------------------------------
# Kilohertz, not hertz: 2.637 kHz = 2637 Hz = E7.
# The pitch is what a partial's "ratio" multiplies, so partial 5.4 at this
# setting lands at 14.2 kHz. Keep it under ~5 kHz or the top partials vanish
# past Nyquist (22050 Hz) and the sound gets duller, not higher.
# Examples: 0.882 (the old beep, A5) · 1.318 (E6) · 2.637 (E7, current)
#           3.100 (G7) · 4.186 (C8, very shrill)
PITCH_KHZ = 2.637

# Per-strike pitch offset in semitones, applied once per repeat.
# 0.0 = every ding identical. 2.0 = each ding 2 semitones higher (rising
# "ding-ding-ding-ding"). -2.0 = falling. Keep small; ±12 stays musical.
PITCH_STEP_SEMITONES = 0.0

# ---------------------------------------------------------------------------
# TIMING — how long one ding lasts, and how they are spaced.
# ---------------------------------------------------------------------------
# Total span of ONE ding in milliseconds, tail included. 300 ms is a short
# ring; below ~120 ms it starts to read as a click, above ~800 ms as a gong.
# Examples: 150 (snappy) · 300 (current) · 500 (long ring)
DURATION_MS = 300.0

# How many dings in the file.
# Examples: 1 (single cue) · 4 (current)
REPEAT = 4

# Silence between dings in milliseconds. The ding itself already decays to
# about -40 dB by the end of DURATION_MS, so 30-60 ms is enough to hear each
# one as its own strike. 0 joins them back to back.
GAP_MS = 50.0

# ---------------------------------------------------------------------------
# TIMBRE — the partials that make this a bell instead of a pure tone.
# ---------------------------------------------------------------------------
# One row per sine overtone: (frequency_ratio, amplitude, decay_ms)
#   frequency_ratio : multiples of PITCH_KHZ. Bells use INHARMONIC ratios
#                     (2.76, 4.07, 5.4); tidy ratios (2, 3, 4) sound like an
#                     organ, not a bell.
#   amplitude       : 0.0-1.0, relative loudness of that overtone. Higher
#                     partials at high amplitude = bright/metallic; low =
#                     round/soft.
#   decay_ms        : how long that overtone rings. High partials should decay
#                     faster than the fundamental, which is what thins the tail
#                     out naturally instead of stopping abruptly.
# Current set = bright ding: fundamental rings 135 ms, the 5.4 partial 34 ms,
# and the 1.003 twin (0.3% sharp) beats slowly against the fundamental — that
# beating is what stopped it sounding like a tick. Drop the twin to lose it.
# Examples: [[1.0, 1.0, 135]] alone = pure sine (dull, test tone).
#           [[1.0, 1.0, 200], [2.0, 0.3, 80]] = softer, fewer overtones.
PARTIALS = [
    (1.000, 1.00, 135.0),
    (1.003, 0.32, 130.0),
    (2.000, 0.40, 95.0),
    (2.760, 0.26, 70.0),
    (4.070, 0.14, 48.0),
    (5.400, 0.08, 34.0),
]

# Global roll-off applied on top of the partials' own decay, in milliseconds.
# 800 = effectively off (the partials above are the real decay). Lower values
# shorten everything at once: 100 is fairly abrupt, 50 turns the ding into a
# click. This is the loud, blunt "make it stop sooner" lever.
MAIN_TAU_MS = 800.0

# Attack ramp in milliseconds: 0 clicks, 1-3 is a crisp strike, 20 smears the
# transient into a swell.
ATTACK_MS = 3.0

# Fade-out at the very end of the ding in milliseconds, so the file never ends
# mid-waveform (which clicks when the next ding or silence starts).
RELEASE_MS = 25.0

# ---------------------------------------------------------------------------
# LEVEL — how loud the file is.
# ---------------------------------------------------------------------------
# Target RMS in 16-bit sample units (0-32767). Perceived loudness lives here:
# 5700 is the current cue; 2900 is the quiet first bell; 9000+ is loud and the
# limiter has to crush peaks to get there.
TARGET_RMS = 5700

# LIMITER = True drives the signal into a soft knee so loudness can rise after
# the peak already sits at full scale — it trades crest factor for level and,
# pushed hard, flattens a ding into a tick. At the current settings the drive
# lands at 0.92x, i.e. the limiter is idle and the file is linear.
# Set LIMITER = False to bypass it entirely (pure additive bell; may clip, the
# run summary reports the clipped sample count).
LIMITER = True

# Knee (where the limiter starts working) and ceiling (hard limit), as
# fractions of full scale. 0.85 starts at -1.4 dBFS, 0.97 is -0.3 dBFS.
KNEE = 0.85
CEILING = 0.97

# ---------------------------------------------------------------------------
# FILE — where and in what format.
# ---------------------------------------------------------------------------
# Output path. A relative path is resolved against the directory you run the
# command from, so an absolute path is safer for on-demand runs.
OUTPUT = "/home/pmpmt/python/261129-biometric-access-gate/motion-detector-take-n-photos-enroll-16h00/motion-detector-enroll/src/motion-detect-take-n-photos/tone-four-dings.wav"

# DERIVED_NAME = True names each render after its own settings instead of
# overwriting OUTPUT, so an older sound is never lost:
#   cue-4x300ms-2.637kHz.wav             only the defaults
#   cue-8x300ms-2.637kHz-gap80ms.wav     non-default levers appear as suffixes
#   cue-3x300ms-3.1kHz-step+2st-rms9000.wav
# A name already holding *different* bytes gets -2, -3, ...; identical bytes reuse
# the name. False (default) writes OUTPUT every time, which is what a project cue
# with a fixed filename wants. CLI: --derived-name / --fixed-name.
DERIVED_NAME = True

# Sample rate in Hz. 44100 matches aplay/camera-project defaults; 48000 is fine
# too. Bit depth is fixed at 16-bit mono (what aplay plays everywhere).
SAMPLE_RATE = 44100
