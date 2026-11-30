"""Synthesize short bell "ding" WAV cues (no bass), driven by a config file.

Usage
-----
  make-tone-ding                     # read make-tone-ding.config.py, write OUTPUT
  make-tone-ding --pitch-khz 3.1     # CLI flags override the config
  make-tone-ding --out /tmp/one.wav --repeat 1 --duration 200
  make-tone-ding --config other.config.py

Precedence: CLI flag > config file > built-in DEFAULTS below. Delete the config
file, or any single line in it, and the built-in value is used — the defaults
reproduce the shipped cue byte-for-byte.

Amplitude stage: the additive bell is peak-normalized, then driven through the
soft limiter toward TARGET_RMS. That trades crest factor for loudness instead of
hard-clipping, which is what allows louder revisions once the peak already sits
at full scale. With the shipped settings the drive lands below 1x, i.e. the
limiter is idle.
"""

import hashlib
import importlib.util
import math
import struct
import sys
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_CONFIG = HERE / "make-tone-ding.config.py"

# Every lever, with the value it holds today. These are the fallback: a config
# file may override any subset, and anything it omits lands here.
DEFAULTS: dict[str, object] = {
    "PITCH_KHZ": 2.637,  # fundamental, kHz — 2.637 = 2637 Hz = E7
    "PITCH_STEP_SEMITONES": 0.0,  # per-strike pitch offset, 0 = identical dings
    "DURATION_MS": 300.0,  # span of one ding, tail included
    "REPEAT": 4,  # how many dings
    "GAP_MS": 50.0,  # silence between dings
    "PARTIALS": [  # (ratio, amplitude, decay_ms) per overtone
        (1.000, 1.00, 135.0),
        (1.003, 0.32, 130.0),
        (2.000, 0.40, 95.0),
        (2.760, 0.26, 70.0),
        (4.070, 0.14, 48.0),
        (5.400, 0.08, 34.0),
    ],
    "MAIN_TAU_MS": 800.0,  # extra global roll-off; 800 = effectively off
    "ATTACK_MS": 3.0,  # ramp in
    "RELEASE_MS": 25.0,  # fade at the end of each ding
    "TARGET_RMS": 5700,  # loudness, 16-bit sample units
    "LIMITER": True,  # False = bypass the soft limiter (may clip)
    "KNEE": 0.85,  # limiter knee, fraction of full scale
    "CEILING": 0.97,  # limiter ceiling, fraction of full scale
    "OUTPUT": "tone-fine-ding.wav",  # relative paths resolve against the cwd
    "DERIVED_NAME": False,  # True = name each render after its settings, never overwrite
    "SAMPLE_RATE": 44100,
}

# CLI flag -> DEFAULTS key. Flags take the unit the config comments document.
FLAGS: dict[str, str] = {
    "--pitch-khz": "PITCH_KHZ",
    "--step": "PITCH_STEP_SEMITONES",
    "--duration": "DURATION_MS",
    "--repeat": "REPEAT",
    "--gap": "GAP_MS",
    "--rms": "TARGET_RMS",
    "--out": "OUTPUT",
    "--derived-name": "DERIVED_NAME",
    "--fixed-name": "DERIVED_NAME",
}
INT_KEYS = {"REPEAT", "TARGET_RMS", "SAMPLE_RATE"}
FLOAT_KEYS = {"PITCH_KHZ", "PITCH_STEP_SEMITONES", "DURATION_MS", "GAP_MS"}
BOOL_KEYS = {"LIMITER", "DERIVED_NAME"}
STR_KEYS = {"OUTPUT"}  # everything else in FLAGS parses as a number


def load_config(path: Path, settings: dict[str, object]) -> Path | None:
    """Apply a .py config file's values onto settings. Missing file is not fatal."""
    if not path.is_file():
        return None
    spec = importlib.util.spec_from_file_location("made_tone_ding_config", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"[FAIL] cannot load config: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for key in DEFAULTS:
        if hasattr(module, key):
            settings[key] = getattr(module, key)
    return path


def parse_args(argv: list[str]) -> tuple[Path | None, dict[str, object], str | None]:
    """Return (config path, flag overrides, output path) from argv."""
    if any(a in ("-h", "--help") for a in argv):
        print(__doc__)
        print("Levers (config file keys / CLI flags):")
        for key, value in DEFAULTS.items():
            flag = next((f for f, k in FLAGS.items() if k == key), "")
            print(f"  {key:<22} {str(value)[:60]:<62} {flag}")
        print(f"\nConfig file: {DEFAULT_CONFIG}\n")
        raise SystemExit(0)
    rest = list(argv)
    config = None
    if "--config" in rest:
        i = rest.index("--config")
        if i + 1 >= len(rest):
            raise SystemExit("[FAIL] --config needs a path")
        config = Path(rest[i + 1]).expanduser()
        del rest[i : i + 2]
    out = None
    overrides: dict[str, object] = {}
    i = 0
    while i < len(rest):
        arg = rest[i]
        if not arg.startswith("--"):
            out = out or arg  # first bare argument is the output path
            i += 1
            continue
        name, sep, value = arg.partition("=")
        if name not in FLAGS:
            raise SystemExit(f"[FAIL] unknown flag {name} (known: {', '.join(sorted(FLAGS))})")
        if not sep:  # allow "--repeat 4" as well as "--repeat=4"
            if name in ("--derived-name", "--fixed-name"):
                value = "true" if name == "--derived-name" else "false"
            elif i + 1 >= len(rest) or rest[i + 1].startswith("--"):
                raise SystemExit(f"[FAIL] {name} needs a value, e.g. {name}=<value>")
            else:
                value = rest[i + 1]
                i += 1
        key = FLAGS[name]
        try:
            if key in STR_KEYS:
                overrides[key] = value
            elif key in BOOL_KEYS:
                overrides[key] = value.lower() in ("1", "true", "on", "yes")
            elif key in INT_KEYS:
                overrides[key] = int(value)
            else:
                overrides[key] = float(value)
        except ValueError:
            raise SystemExit(f"[FAIL] {name} got {value!r}, which is not a number")
        i += 1
    return config, overrides, out


def render(settings: dict[str, object]) -> tuple[list[int], float, float]:
    sr = int(settings["SAMPLE_RATE"])
    pitch = float(settings["PITCH_KHZ"]) * 1000.0
    seconds = float(settings["DURATION_MS"]) / 1000.0
    step = float(settings["PITCH_STEP_SEMITONES"])
    repeat = max(1, int(settings["REPEAT"]))
    gap = max(0.0, float(settings["GAP_MS"])) / 1000.0
    partials = settings["PARTIALS"]
    main_tau = max(1e-3, float(settings["MAIN_TAU_MS"]) / 1000.0)
    attack = max(0.0, float(settings["ATTACK_MS"]) / 1000.0)
    release = max(1e-3, float(settings["RELEASE_MS"]) / 1000.0)
    target = float(settings["TARGET_RMS"]) / 32767.0
    limiter = bool(settings["LIMITER"])
    knee = float(settings["KNEE"])
    ceiling = float(settings["CEILING"])

    def limit(v: float, drive: float) -> float:
        s = v * drive
        if not limiter or abs(s) <= knee:
            return s
        over = abs(s) - knee
        return math.copysign(knee + (ceiling - knee) * math.tanh(over / (ceiling - knee)), s)

    def raw(f0: float) -> list[float]:
        n = int(sr * seconds)
        buf = []
        for i in range(n):
            t = i / sr
            s = 0.0
            for ratio, amp, tau_ms in partials:
                freq = f0 * float(ratio)
                if freq >= sr / 2 or tau_ms <= 0:
                    continue
                s += float(amp) * math.exp(-t / (float(tau_ms) / 1000.0)) * math.sin(
                    2 * math.pi * freq * t
                )
            s *= math.exp(-t / main_tau)
            if attack > 0:
                s *= 0.5 - 0.5 * math.cos(math.pi * min(1.0, t / attack))
            tail = (seconds - t) / release
            if tail < 1.0:  # no click at the cut
                s *= 0.5 - 0.5 * math.cos(math.pi * max(0.0, tail))
            buf.append(s)
        peak = max(abs(v) for v in buf) or 1.0
        return [v / peak for v in buf]

    first = raw(pitch)
    lo, hi = 0.10, 40.0
    for _ in range(60):  # bisect the drive that lands on TARGET_RMS
        mid = (lo + hi) / 2
        driven = [limit(v, mid) for v in first]
        if math.sqrt(sum(v * v for v in driven) / len(driven)) < target:
            lo = mid
        else:
            hi = mid
    drive = (lo + hi) / 2  # shared by every strike, so they stay equally loud

    silence = [0] * int(sr * gap)
    frames: list[int] = []
    for strike in range(repeat):
        f0 = pitch * 2 ** (strike * step / 12.0)
        one = raw(f0) if strike else first
        if strike:
            frames.extend(silence)
        frames.extend(int(max(-32768, min(32767, round(limit(v, drive) * 32767)))) for v in one)
    return frames, drive, pitch


def derived_path(out: Path, frames: list[int], settings: dict[str, object]) -> Path:
    """Name a render after its settings, so an old sound is never overwritten.

    `cue-8x300ms-2.637kHz.wav`, then `-gap80ms`, `-step+4st`, `-rms9000`, `-nolimiter`
    only when they differ from the documented defaults. If a file of that name already
    holds different bytes (e.g. changed partials), `-2`, `-3`, ... keep both.
    """
    gap = float(settings["GAP_MS"])
    step = float(settings["PITCH_STEP_SEMITONES"])
    rms = float(settings["TARGET_RMS"])
    stem = (
        f"{out.stem}-{int(settings['REPEAT'])}x{float(settings['DURATION_MS']):g}ms"
        f"-{float(settings['PITCH_KHZ']):g}kHz"
    )
    if gap != 50:
        stem += f"-gap{gap:g}ms"
    if step != 0:
        stem += f"-step{step:+g}st"
    if rms != 5700:
        stem += f"-rms{rms:g}"
    if not settings["LIMITER"]:
        stem += "-nolimiter"
    payload = struct.pack("<%dh" % len(frames), *frames)
    digest = hashlib.sha256(payload).digest()
    for suffix in [""] + [f"-{n}" for n in range(2, 100)]:
        candidate = out.with_name(f"{stem}{suffix}.wav")
        if not candidate.exists():
            return candidate
        # Skip the 44-byte PCM header this engine always writes, so this compares
        # samples to samples (comparing whole files to a payload never matches).
        if hashlib.sha256(candidate.read_bytes()[44:]).digest() == digest:
            return candidate  # identical bytes: rewriting it is harmless and the index refuses a duplicate
    raise SystemExit(f"[FAIL] too many variants of {stem}.wav in {out.parent}")


def main() -> None:
    config_path, overrides, positional = parse_args(sys.argv[1:])
    settings = dict(DEFAULTS)
    used = load_config(config_path or DEFAULT_CONFIG, settings)  # file beats defaults
    settings.update(overrides)  # flags beat the file
    out = (
        Path(positional).expanduser()
        if positional
        else Path(str(settings["OUTPUT"])).expanduser()
    )
    sr = int(settings["SAMPLE_RATE"])
    frames, drive, pitch = render(settings)
    out.parent.mkdir(parents=True, exist_ok=True)  # the palette may name a folder that does not exist yet
    if settings["DERIVED_NAME"]:
        out = derived_path(out, frames, settings)
    payload = struct.pack("<%dh" % len(frames), *frames)
    with wave.open(str(out), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(payload)
    peak = max(abs(v) for v in frames)
    rms = math.sqrt(sum(v * v for v in frames) / len(frames))
    used_n = sum(
        1 for r, a, t in settings["PARTIALS"] if pitch * float(r) < sr / 2 and float(t) > 0
    )
    print(
        f"{out}: {len(frames) / sr:.3f}s  pitch={float(settings['PITCH_KHZ']):.3f} kHz "
        f"({pitch:.0f} Hz)  dur={float(settings['DURATION_MS']):.0f}ms  "
        f"repeat={int(settings['REPEAT'])}  gap={float(settings['GAP_MS']):.0f}ms  "
        f"step={float(settings['PITCH_STEP_SEMITONES']):+.1f}st"
    )
    print(
        f"  peak={peak} ({20 * math.log10(peak / 32768) if peak else -999:.1f} dBFS)  "
        f"rms={rms:.0f} (target {float(settings['TARGET_RMS']):.0f})  drive={drive:.2f}x  "
        f"limiter={'on' if settings['LIMITER'] else 'off'}  "
        f"partials={used_n}/{len(settings['PARTIALS'])}  "
        f"clipped={sum(1 for v in frames if abs(v) >= 32767)}"
    )
    print(f"  config: {used if used else 'none (built-in defaults)'}")


if __name__ == "__main__":
    main()
