"""Voice settings for `/say` — short spoken phrases filed as artifacts.

These are clips for an app to play back ("Welcome, enter your password"), not reply
speech. Nothing here touches `~/.pi/agent/scripts/speech/speak.sh`, which stays the
one seam for what the agent *says to the user*; this pipeline only writes files into
the artifacts tree.

Run:  /say "Welcome, enter your password"
      /say --voice pt_PT-tugão-medium "Introduza a palavra-passe"
      python3 scripts/say.py "text" [--out PATH] [--voice NAME] [--length-scale 1.2]
"""

# ---------------------------------------------------------------------------
# ENGINE
# ---------------------------------------------------------------------------
# piper is the good one and is already installed; espeak is the fallback for
# voices piper has no model for. espeak is intelligible and robotic — fine for a
# placeholder, not for a product.
ENGINE = "piper"  # piper | espeak

# piper voice = the model file name without .onnx, from PIPER_VOICES below.
# Installed: en_US-lessac-medium (clean female, US), pt_PT-tugão-medium (PT-PT).
VOICE = "en_US-lessac-medium"

# Where the models and the binary live. Change only if the venv moves.
PIPER_BIN = "/home/pmpmt/.local/venvs/piper/bin/piper"
PIPER_VOICES = "/home/pmpmt/.local/share/piper-voices"

# espeak only: language and words-per-minute.
ESPEAK_VOICE = "en"
ESPEAK_SPEED = 165

# ---------------------------------------------------------------------------
# HOW IT SOUNDS
# ---------------------------------------------------------------------------
# Speaking rate. 0.7 = fast, 1.0 = the voice's own pace, 1.3 = slow and clear,
# 1.6 = deliberate (accessibility prompts). Settled 2026-11-30 on 1.3125 for in-app
# prompts: the piper PT/EN voices at 1.05 ran a touch fast; this is +25% over that.
LENGTH_SCALE = 1.3125

# Timbre variation, 0.0-1.0. Lower = flatter and more consistent between runs,
# which is what you want when the same phrase is generated twice. Above ~0.8 it
# starts to sound unsteady.
NOISE_SCALE = 0.667

# Phoneme-duration variation, 0.0-1.0. This is the one that changes the rhythm
# (and which syllables get emphasis) between runs. 0.0 gives a metronomic,
# repeatable read; 0.8 is natural but never twice the same. For a phrase that
# must match its siblings exactly, use 0.0-0.3.
NOISE_W = 0.5

# ---------------------------------------------------------------------------
# LOUDNESS AND FORMAT — a clip must not need the phone's volume changing
# ---------------------------------------------------------------------------
# One-pass ffmpeg loudnorm to a fixed perceived level. App prompts play over
# other audio, so a consistent LUFS matters more than an untouched waveform.
LOUDNORM = True
TARGET_LUFS = -16.0  # -16 is the usual target for mobile/app playback

# 0 keeps the model's own rate (22050 Hz for the medium voices). Set 44100 when
# the app's audio stack prefers it; the file grows, nothing else changes.
RESAMPLE_HZ = 0

# Characters allowed in one phrase. A prompt is a sentence, not a paragraph.
MAX_CHARS = 240

# 0 = speak the text as one utterance (natural prosody, but piper runs the first
# words together and trails off at the end). Above 0 = synthesize each word on its
# own and join them with exactly this much silence, trimmed so the gap is real:
# 250 ms is brisk but even, 400 ms is deliberate. Every word then gets identical
# spacing and no word swallows the next. The value is part of the file name (-wgN).
WORD_GAP_MS = 0

# ---------------------------------------------------------------------------
# WHERE IT GOES
# ---------------------------------------------------------------------------
# Directory for the clips. They are also registered in the artifacts index, so
# `/artifacts --kind voices --search password` finds them later.
VOICE_DIR = "/home/pmpmt/.pi/artifacts/audio-creator/voices"

# Name each clip after its own text and settings, so a re-generated variant never
# overwrites the one already shipped in an app: voice-welcome-enter-your-password-
# lessac-1.05.wav, then -2, -3 when the words are the same but the settings differ.
DERIVED_NAME = True
