# Inbox: agreed future work for audio-creator

Work agreed but not done immediately. Newest at the bottom.

## Phase two — synthesized voices (agreed 2026-11-30, not started)

The agent's second sound family: speech/voice synthesis, added beside the tone renderer, not
replacing it. Nothing here is built yet; a request for a voice is answered with that fact.

Known shape, decided when it starts, not now:

- Engine candidate: `piper` (already installed for the TTS seam in
  `~/.pi/agent/scripts/speech/speak.sh`) or `espeak-ng` as the fallback.
- Same architecture as `/tone`: one documented config of levers, one CLI, a deterministic slash
  command, no model turn for the render.
- Open questions: voice model storage (they are large — home server's RTX 3060 or the laptop?),
  per-voice config vs one config with a voice name, and whether it reuses `speak.sh` or wraps it.
