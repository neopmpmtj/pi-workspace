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
import json
import math
import re
import shutil
import struct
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
    "WORD_GAP_MS": 0,  # >0: synthesize each word separately and join with this silence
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
    gap = int(settings["WORD_GAP_MS"])
    tail = f"-wg{gap}" if gap else ""
    return out.with_name(
        f"voice-{slug(text)}-{slug(short)}-{float(settings['LENGTH_SCALE']):g}{tail}-{digest}.wav"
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


def join_words(text: str, out: Path, settings: dict[str, object], gap_ms: int, scratch: Path) -> None:
    """One clip, one word at a time, equal silence between — even spacing by construction."""
    words = [w for w in re.split(r"\s+", text.strip()) if w]
    pieces: list[list[int]] = []
    rate = 0
    for index, word in enumerate(words):
        piece = scratch / f"w{index}.wav"
        synthesize(word, piece, settings)
        frames, rate = wav_frames(piece)
        pieces.append(trim(frames, rate))  # piper pads each clip; the silence must be ours
    silence = [0] * int(rate * gap_ms / 1000)
    joined: list[int] = []
    for index, frames in enumerate(pieces):
        if index:
            joined.extend(silence)
        joined.extend(frames)
    with wave.open(str(out), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<%dh" % len(joined), *joined))


def trim(frames: list[int], rate: int, keep_ms: int = 15) -> list[int]:
    """Drop piper's leading/trailing silence so the join is exactly the gap asked for."""
    threshold = max(abs(v) for v in frames) * 0.02 if frames else 0
    first = next((i for i, v in enumerate(frames) if abs(v) > threshold), 0)
    last = next((i for i, v in enumerate(reversed(frames)) if abs(v) > threshold), 0)
    pad = int(rate * keep_ms / 1000)
    return frames[max(0, first - pad) : len(frames) - max(0, last - pad)]


def polish(out: Path, settings: dict[str, object]) -> list[str]:
    """Loudness and sample rate. Returns the receipt notes.

    Two-pass loudnorm (measure, then one static gain in linear mode). Single-pass
    loudnorm is dynamic and audibly ramps a short clip — the first words loud, the
    tail quiet — which is why this is not one filter.
    """
    notes: list[str] = []
    need_norm = bool(settings["LOUDNORM"])
    rate = int(settings["RESAMPLE_HZ"])
    if not (need_norm or rate > 0):
        return notes
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return ["ffmpeg missing: kept the raw synth"]
    audio_rate = rate or wav_frames(out)[1]

    filters: list[str] = []
    if need_norm:
        target = f"loudnorm=I={float(settings['TARGET_LUFS']):g}:TP=-1.5:LRA=11"
        measured = measure_loudness(ffmpeg, out, target)
        if measured:
            filters.append(f"{target}:{measured}:linear=true")
            notes.append(f"loudnorm {float(settings['TARGET_LUFS']):g} LUFS (two-pass, linear)")
        else:
            filters.append(f"{target}:linear=true")
            notes.append("loudnorm (measure failed, dynamic)")
    if rate > 0:
        filters.append(f"aresample={rate}")
        notes.append(f"{rate} Hz")

    polished = out.with_suffix(".polished.wav")
    run([
        ffmpeg, "-y", "-loglevel", "error", "-i", str(out),
        "-af", ",".join(filters), "-ar", str(audio_rate), "-ac", "1", str(polished),
    ])
    polished.replace(out)
    return notes


def measure_loudness(ffmpeg: str, file: Path, target: str) -> str | None:
    """First loudnorm pass: the measured values, as the key=value string pass two wants."""
    result = subprocess.run(
        [ffmpeg, "-hide_banner", "-nostats", "-i", str(file), "-af", f"{target}:print_format=json", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return None
    try:
        payload = json.loads(result.stderr[result.stderr.rindex("{") : result.stderr.rindex("}") + 1])
        return "measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={}".format(
            payload["input_i"], payload["input_tp"], payload["input_lra"],
            payload["input_thresh"], payload["target_offset"],
        )
    except (ValueError, KeyError):
        return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Synthesize one short spoken phrase.")
    parser.add_argument("text", nargs="?", help="the phrase to synthesize")
    parser.add_argument("--out", help="exact output path (disables the derived name)")
    parser.add_argument("--voice", help="piper voice model name")
    parser.add_argument("--length-scale", type=float, help="speaking rate; >1 is slower")
    parser.add_argument("--config", help="another voice config file")
    parser.add_argument("--no-loudnorm", action="store_true", help="skip the ffmpeg loudness pass")
    parser.add_argument("--word-gap", type=int, help="synthesize each word separately, joined by this many ms of silence")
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
    if args.word_gap:
        settings["WORD_GAP_MS"] = args.word_gap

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
        gap = int(settings["WORD_GAP_MS"])
        if gap > 0:
            engine = "piper(words)"
            join_words(text, raw, settings, gap, scratch)
        else:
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
        + (f"  wordGap={int(settings['WORD_GAP_MS'])}ms" if int(settings["WORD_GAP_MS"]) else "")
    )
    print(
        f"  {rate} Hz · peak {peak} · rms {rms:.0f} · "
        f"{' · '.join(notes) if notes else 'untouched'}"
    )
    print(f"  config: {used if used else 'none (built-in defaults)'}")


if __name__ == "__main__":
    main()
