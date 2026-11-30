"""Synthesize one short spoken phrase to a WAV file (piper, espeak fallback).

Deliberately separate from ~/.pi/agent/scripts/speech/speak.sh: that script is the
seam for what the agent says to the user; this one writes clips an app plays back.
Do not merge them — voice playback must keep working while this changes.

  python3 say.py "Welcome, enter your password"
  python3 say.py --voice pt_PT-tugão-medium --length-scale 1.2 "Introduza a palavra-passe"
  python3 say.py --out /tmp/one.wav --no-loudnorm "Testing"
  python3 say.py --espeak "fallback check"
  python3 say.py --config other.config.py "text"

Prints one receipt line: <path>: <duration>s  voice=<voice>  engine=<engine>  ...
Settings: config/voice.config.py (every lever documented there).

Naming: `voice-<first words>-<voice>-<length>-<hash>.wav`, where the hash is the
first 4 hex of sha1 of the exact text. Same text and settings produce the same
name (a re-generation replaces the clip, and the index updates that row); a
different phrase or different settings gets its own file.
"""

import argparse
import hashlib
import importlib.util
import math
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_CONFIG = HERE.parent / "config" / "voice.config.py"

DEFAULTS: dict[str, object] = {
    "ENGINE": "piper",
    "VOICE": "en_US-lessac-medium",
    "PIPER_BIN": str(Path.home() / ".local/venvs/piper/bin/piper"),
    "PIPER_VOICES": str(Path.home() / ".local/share/piper-voices"),
    "ESPEAK_VOICE": "en",
    "ESPEAK_SPEED": 165,
    "LENGTH_SCALE": 1.05,
    "NOISE_SCALE": 0.667,
    "NOISE_W": 0.5,
    "LOUDNORM": True,
    "TARGET_LUFS": -16.0,
    "RESAMPLE_HZ": 0,
    "MAX_CHARS": 240,
    "VOICE_DIR": str(Path.home() / ".pi/artifacts/audio-creator/voices"),
    "DERIVED_NAME": True,
}


def load(path: Path, settings: dict[str, object]) -> Path | None:
    if not path.is_file():
        return None
    spec = importlib.util.spec_from_file_location("voice_config", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"[FAIL] cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for key in DEFAULTS:
        if hasattr(module, key):
            settings[key] = getattr(module, key)
    return path


def slug(text: str, words: int = 6) -> str:
    clean = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return "-".join(clean.split("-")[:words])[:44] or "phrase"


def derived_name(text: str, settings: dict[str, object], out: Path) -> Path:
    """`voice-welcome-enter-your-password-lessac-1.05-1a2b.wav` — stable for one phrase."""
    voice = str(settings["VOICE"])
    short = voice.split("_")[-1].split("-")[0] if "_" in voice else voice
    digest = hashlib.sha1(text.strip().encode("utf-8")).hexdigest()[:4]
    return out.with_name(
        f"voice-{slug(text)}-{slug(short)}-{float(settings['LENGTH_SCALE']):g}-{digest}.wav"
    )


def wav_frames(file: Path) -> tuple[list[int], int]:
    with wave.open(str(file), "rb") as w:
        return list(struct_unpack(w)), w.getframerate()


def struct_unpack(w: wave.Wave_read) -> tuple[int, ...]:
    import struct

    return struct.unpack("<%dh" % w.getnframes(), w.readframes(w.getnframes()))


def run(cmd: list[str], text: str | None = None) -> None:
    result = subprocess.run(cmd, input=text, text=True, capture_output=True)
    if result.returncode != 0:
        lines = (result.stderr or result.stdout or "").strip().splitlines()
        raise SystemExit(f"[FAIL] {' '.join(cmd[:1])} failed: {lines[-1] if lines else 'no output'}")


def synthesize(text: str, out: Path, settings: dict[str, object]) -> str:
    engine = str(settings["ENGINE"]).lower()
    if engine == "piper":
        voices = Path(str(settings["PIPER_VOICES"]))
        model = voices / f"{settings['VOICE']}.onnx"
        if not model.is_file():
            available = sorted(p.name.removesuffix(".onnx") for p in voices.glob("*.onnx"))
            raise SystemExit(f"[FAIL] no voice model {model}. Installed: {', '.join(available) or 'none'}")
        binary = Path(str(settings["PIPER_BIN"]))
        if not binary.is_file():
            raise SystemExit(f"[FAIL] piper not found at {binary}")
        run(
            [
                str(binary), "-m", str(model), "-f", str(out),
                "--length_scale", f"{float(settings['LENGTH_SCALE']):g}",
                "--noise_scale", f"{float(settings['NOISE_SCALE']):g}",
                "--noise_w", f"{float(settings['NOISE_W']):g}",
            ],
            text=f"{text}\n",
        )
        return "piper"
    if engine == "espeak":
        if shutil.which("espeak-ng") is None:
            raise SystemExit("[FAIL] espeak-ng is not installed")
        speed = max(80, int(round(float(settings["ESPEAK_SPEED"]) / float(settings["LENGTH_SCALE"]))))
        run(["espeak-ng", "-v", str(settings["ESPEAK_VOICE"]), "-s", str(speed), "-w", str(out)], text=text)
        return "espeak"
    raise SystemExit(f"[FAIL] unknown ENGINE {engine} (piper | espeak)")


def polish(out: Path, settings: dict[str, object]) -> list[str]:
    """Loudness and sample rate in one ffmpeg pass; returns the receipt notes."""
    notes: list[str] = []
    need_norm = bool(settings["LOUDNORM"])
    rate = int(settings["RESAMPLE_HZ"])
    if not (need_norm or rate > 0):
        return notes
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return ["ffmpeg missing: kept the raw synth"]
    filters: list[str] = []
    if need_norm:
        filters.append(f"loudnorm=I={float(settings['TARGET_LUFS']):g}:TP=-1.5:LRA=11")
        notes.append(f"loudnorm {float(settings['TARGET_LUFS']):g} LUFS")
    if rate > 0:
        filters.append(f"aresample={rate}")
        notes.append(f"{rate} Hz")
    polished = out.with_suffix(".polished.wav")
    # loudnorm upsamples to 192 kHz on its own; pin the output rate to what this clip should be.
    keep = int(settings["RESAMPLE_HZ"]) or wav_frames(out)[1]
    run([
        ffmpeg, "-y", "-loglevel", "error", "-i", str(out),
        "-af", ",".join(filters), "-ar", str(keep), "-ac", "1", str(polished),
    ])
    polished.replace(out)
    return notes


def main() -> None:
    parser = argparse.ArgumentParser(description="Synthesize one short spoken phrase.")
    parser.add_argument("text", nargs="?", help="the phrase to synthesize")
    parser.add_argument("--out", help="exact output path (disables the derived name)")
    parser.add_argument("--voice", help="piper voice model name")
    parser.add_argument("--length-scale", type=float, help="speaking rate; >1 is slower")
    parser.add_argument("--config", help="another voice config file")
    parser.add_argument("--no-loudnorm", action="store_true", help="skip the ffmpeg loudness pass")
    parser.add_argument("--espeak", action="store_true", help="force the espeak fallback")
    args = parser.parse_args()

    settings = dict(DEFAULTS)
    used = load(Path(args.config).expanduser() if args.config else DEFAULT_CONFIG, settings)
    if args.voice:
        settings["VOICE"] = args.voice
    if args.length_scale:
        settings["LENGTH_SCALE"] = args.length_scale
    if args.no_loudnorm:
        settings["LOUDNORM"] = False
    if args.espeak:
        settings["ENGINE"] = "espeak"

    text = " ".join((args.text or "").split())
    if not text:
        raise SystemExit('[FAIL] nothing to say. Usage: say.py "text to speak"')
    limit = int(settings["MAX_CHARS"])
    if len(text) > limit:
        raise SystemExit(f"[FAIL] {len(text)} characters, limit {limit}. A prompt is a sentence, not a paragraph.")

    if args.out:
        out = Path(args.out).expanduser()
    else:
        directory = Path(str(settings["VOICE_DIR"])).expanduser()
        directory.mkdir(parents=True, exist_ok=True)
        out = directory / f"voice-{slug(text)}.wav"
        if bool(settings["DERIVED_NAME"]):
            out = derived_name(text, settings, out)
    out.parent.mkdir(parents=True, exist_ok=True)

    scratch = Path(tempfile.mkdtemp())
    try:
        raw = scratch / "raw.wav"
        engine = synthesize(text, raw, settings)
        shutil.copyfile(raw, out)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

    notes = polish(out, settings)
    frames, rate = wav_frames(out)
    seconds = len(frames) / rate if rate else 0.0
    peak = max(abs(v) for v in frames) if frames else 0
    rms = math.sqrt(sum(v * v for v in frames) / len(frames)) if frames else 0.0
    print(
        f"{out}: {seconds:.3f}s  voice={settings['VOICE']}  engine={engine}  "
        f"length={float(settings['LENGTH_SCALE']):g}  noiseW={float(settings['NOISE_W']):g}  chars={len(text)}"
    )
    print(
        f"  {rate} Hz · peak {peak} · rms {rms:.0f} · "
        f"{' · '.join(notes) if notes else 'untouched'}"
    )
    print(f"  config: {used if used else 'none (built-in defaults)'}")


if __name__ == "__main__":
    main()
