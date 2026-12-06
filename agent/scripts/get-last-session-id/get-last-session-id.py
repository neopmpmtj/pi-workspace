#!/usr/bin/env python3
"""Last pi session (id + path) and, optionally, the last N me->you interactions in it.

pi stores sessions as  <agent-home>/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl
where <encoded-cwd> is the cwd with the leading "/" dropped and / \\ : replaced by "-",
wrapped in "--" ... "--"   (see dist/core/session-manager.js, getDefaultSessionDirPath).

Session lookup — it finds the last session from any directory:
  1. encoded : <agent-home>/sessions/<encoded-cwd>/      (the folder pi writes for $PWD)
  2. header  : any folder whose session header says cwd == $PWD (odd encodings, moved home)
  3. global  : newest .jsonl across every folder under <agent-home>/sessions/
Agent home: --dir, else $PWD when it holds a sessions/ folder, else $PI_CODING_AGENT_DIR,
else ~/.pi/agent.

How many interactions: `-n N` on the command line, else `RECALL["last-n-interactions"]`
in `<pi-root>/prompt_build_config.py` (the same number the prompt-build extension puts in
the system prompt — one knob, one place), else 1. `0` prints the session only. An interaction
is one user message plus the assistant text that follows it — no thinking, no tool calls, no
tool results, no system prompt, no injected custom_message context. This script's own
config.json holds only presentation: timestamps, header style, a pinned session.

Examples
    get-last-session-id.py                    # id + path + last interaction
    get-last-session-id.py --id-only          # just the uuid
    get-last-session-id.py --path-only        # just the .jsonl path
    get-last-session-id.py -n 3               # last 3 interactions
    get-last-session-id.py -n 0               # session only, no interactions
    get-last-session-id.py --json             # everything as one JSON object
    get-last-session-id.py --session-id <uuid> | --session <file>
    get-last-session-id.py --all 5            # five newest session paths
    get-last-session-id.py --print-config
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

DEFAULT_AGENT_HOME = Path.home() / ".pi" / "agent"
HEADER_PROBE_BYTES = 8192  # the first JSONL line of a session is the header

HERE = Path(__file__).resolve().parent
CONFIG_PATH = HERE / "config.json"

CONFIG_DEFAULTS = {
    "include_timestamps": True,
    "header_style": "markdown",   # markdown | plain
    "session": None,        # explicit .jsonl, else newest
    "agent_home": None,     # explicit agent home, else auto
}


# ── config ────────────────────────────────────────────────────────────────────────────────


def load_config(path: Path) -> dict:
    cfg = dict(CONFIG_DEFAULTS)
    if not path.exists():
        return cfg
    try:
        raw = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[warn] {path}: {exc} — using built-in defaults", file=sys.stderr)
        return cfg
    if not isinstance(raw, dict):
        print(f"[warn] {path}: not a JSON object — using built-in defaults", file=sys.stderr)
        return cfg
    for key in CONFIG_DEFAULTS:
        if key in raw:
            cfg[key] = raw[key]
    return cfg


# ── session resolution ───────────────────────────────────────────────────────────────────


def encode_cwd(cwd: Path) -> str:
    """Mirror pi's getDefaultSessionDirPath encoding exactly."""
    try:
        raw = str(cwd.resolve())
    except OSError:
        raw = str(cwd)
    if raw[:1] in ("/", "\\"):
        raw = raw[1:]
    for ch in ("/", "\\", ":"):
        raw = raw.replace(ch, "-")
    return f"--{raw}--"


def read_header(path: Path) -> dict:
    """First JSONL line = {type:'session', id, timestamp, cwd, ...}."""
    try:
        with path.open("rb") as fh:
            blob = fh.read(HEADER_PROBE_BYTES)
    except OSError:
        return {}
    for line in blob.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            return {}
        return obj if isinstance(obj, dict) else {}
    return {}


def id_from_name(path: Path) -> str:
    """2026-12-06T08-55-30-907Z_<uuid>.jsonl -> <uuid>."""
    return path.stem.rsplit("_", 1)[-1]


def resolve_agent_home(args: argparse.Namespace, cfg: dict) -> Path:
    if args.dir:
        return Path(args.dir).expanduser()
    if cfg.get("agent_home"):
        return Path(str(cfg["agent_home"])).expanduser()
    cwd = Path.cwd()
    if (cwd / "sessions").is_dir():
        return cwd
    env = os.environ.get("PI_CODING_AGENT_DIR")
    if env:
        return Path(env).expanduser()
    return DEFAULT_AGENT_HOME


def collect_candidates(agent_home: Path, target_cwd: Path) -> tuple[list[Path], str]:
    """Return (files, lookup) using encoded -> header -> global."""
    sessions_root = agent_home / "sessions"

    primary = sessions_root / encode_cwd(target_cwd)
    if primary.is_dir():
        files = sorted(primary.glob("*.jsonl"))
        if files:
            return files, "encoded"

    if not sessions_root.is_dir():
        return [], "missing"

    try:
        wanted = str(target_cwd.resolve())
    except OSError:
        wanted = str(target_cwd)
    buckets: list[Path] = []
    for cand in sorted(sessions_root.iterdir(), key=lambda p: p.name):
        if not cand.is_dir():
            continue
        files = sorted(cand.glob("*.jsonl"))
        buckets.extend(files)
        if any(read_header(f).get("cwd") == wanted for f in files):
            return files, "header-match"

    if buckets:
        return buckets, "global"
    return [], "missing"


def find_session(agent_home: Path, session_id: str | None) -> Path:
    sessions_root = agent_home / "sessions"
    if session_id:
        matches = [p for p in sessions_root.glob(f"*/{session_id}.jsonl")]
        if not matches:
            matches = [p for p in sessions_root.glob(f"*/**/{session_id}.jsonl")]
        if not matches:
            raise SystemExit(f"[FAIL] no session file with id {session_id} under {sessions_root}")
        return matches[0]
    files, _lookup = collect_candidates(agent_home, Path.cwd())
    if not files:
        raise SystemExit(f"[FAIL] no session files under {sessions_root}")
    return max(files, key=lambda p: (p.stat().st_mtime, p.name))


# ── interactions ─────────────────────────────────────────────────────────────────────────


def shared_interactions(agent_home: Path) -> int | None:
    """RECALL["last-n-interactions"] from <pi-root>/prompt_build_config.py.

    That module is the ONE place the number lives: the prompt-build extension asks for it
    explicitly, and this script falls back to it so a hand run shows the same exchanges.
    It is Python already, so it is imported — no JSON, no subprocess. None when the module,
    the RECALL dict, or the number is missing.
    """
    candidate = agent_home.parent / "prompt_build_config.py"
    try:
        spec = importlib.util.spec_from_file_location("prompt_build_config", candidate)
        if spec is None or spec.loader is None:
            return None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    except Exception:  # noqa: BLE001 — a broken config means "no number", never a crash
        return None
    recall = getattr(module, "RECALL", None)
    if not isinstance(recall, dict):
        return None
    value = recall.get("last-n-interactions")
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def text_of(message: dict) -> str:
    """Only the visible text blocks of a message, in order."""
    content = message.get("content")
    if isinstance(content, str):
        return content.strip()
    parts: list[str] = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
                parts.append(block["text"])
    return "\n\n".join(p.strip() for p in parts if p.strip()).strip()


def local_stamp(iso: str | None) -> str:
    if not iso:
        return ""
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return iso
    return dt.astimezone().strftime("%Y-%m-%d %H:%M")


def read_interactions(path: Path) -> list[dict]:
    """[{user:{text,timestamp}, assistant:{text,timestamp}|None}, ...] in file order."""
    interactions: list[dict] = []
    current: dict | None = None
    try:
        fh = path.open("r", encoding="utf-8", errors="replace")
    except OSError as exc:
        raise SystemExit(f"[FAIL] {path}: {exc}")

    with fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue  # a half-written last line is normal in a live session
            if entry.get("type") != "message":
                continue
            message = entry.get("message") or {}
            role = message.get("role")
            if role not in ("user", "assistant"):
                continue
            text = text_of(message)
            if not text:
                continue  # thinking-only or tool-call-only turn
            stamp = local_stamp(entry.get("timestamp"))
            if role == "user":
                current = {"user": {"text": text, "timestamp": stamp}, "assistant": None}
                interactions.append(current)
            elif current is not None:
                if current["assistant"] is None:
                    current["assistant"] = {"text": text, "timestamp": stamp}
                else:  # several text turns before the next user message
                    current["assistant"]["text"] += "\n\n" + text
                    current["assistant"]["timestamp"] = stamp or current["assistant"]["timestamp"]
    return interactions


def render_markdown(picks: list[dict], total: int, timestamps: bool, first_index: int) -> str:
    out: list[str] = []
    for offset, item in enumerate(picks):
        n = first_index + offset
        out.append(f"## {n}/{total} — you" + (f" · {item['user']['timestamp']}" if timestamps else ""))
        out.append(item["user"]["text"])
        out.append("")
        reply = item.get("assistant")
        if reply:
            out.append(f"## {n}/{total} — assistant" + (f" · {reply['timestamp']}" if timestamps else ""))
            out.append(reply["text"])
            out.append("")
    return "\n".join(out).rstrip() + "\n"


def render_text(picks: list[dict]) -> str:
    out: list[str] = []
    for item in picks:
        out.append(item["user"]["text"])
        out.append("")
        if item.get("assistant"):
            out.append(item["assistant"]["text"])
            out.append("")
    return "\n".join(out).rstrip() + "\n"


def copy_to_clipboard(text: str) -> str | None:
    for cmd in (["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
        if shutil.which(cmd[0]):
            try:
                subprocess.run(cmd, input=text.encode(), check=True)
                return cmd[0]
            except (OSError, subprocess.CalledProcessError):
                continue
    return None


# ── main ─────────────────────────────────────────────────────────────────────────────────


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="get-last-session-id.py",
        description="Print the last pi session (id + path) and, if config.json says so, the last interactions.",
    )
    ap.add_argument("--dir", help="pi agent home (default: auto — see the module docstring)")
    ap.add_argument("--cwd", help="directory whose sessions to look up (default: $PWD)")
    ap.add_argument("--session", help="session .jsonl path (default: newest, or config 'session')")
    ap.add_argument("--session-id", help="session uuid instead of a path")
    ap.add_argument("-n", "--n", "--last", dest="n", type=int, metavar="N",
                    help="interactions to print; 0 = none (default: RECALL in prompt_build_config.py, else 1)")
    ap.add_argument("--no-interactions", action="store_true", help="session only")
    ap.add_argument("--id-only", action="store_true", help="print only the uuid")
    ap.add_argument("--path-only", action="store_true", help="print only the .jsonl path")
    ap.add_argument("--all", type=int, metavar="N", help="print the N newest session paths (no interactions)")
    ap.add_argument("--strict", action="store_true", help="only the folder for --cwd; exit 1 instead of falling back")
    ap.add_argument("--json", action="store_true", help="print one JSON object")
    ap.add_argument("--text-only", action="store_true", help="interactions without headers")
    ap.add_argument("--no-timestamps", action="store_true", help="hide timestamps in interaction headers")
    ap.add_argument("--copy", action="store_true", help="also copy the output to the clipboard")
    ap.add_argument("--max-chars", type=int, metavar="N",
                    help="soft cap on the interaction block: drop the oldest exchanges, then truncate the head")
    ap.add_argument("--config", help="config file (default: config.json beside this script)")
    ap.add_argument("--print-config", action="store_true", help="show the effective config and exit")
    args = ap.parse_args(argv)

    cfg_path = Path(args.config).expanduser() if args.config else CONFIG_PATH
    cfg = load_config(cfg_path)

    agent_home = resolve_agent_home(args, cfg)
    count = args.n if args.n is not None else shared_interactions(agent_home)
    if count is None:
        count = 1
    if count < 0:
        raise SystemExit("[FAIL] --n must be >= 0")
    if args.no_interactions or args.id_only or args.path_only or args.all:
        count = 0
    timestamps = bool(cfg.get("include_timestamps", True)) and not args.no_timestamps

    target_cwd = Path(args.cwd).expanduser() if args.cwd else Path.cwd()
    if not target_cwd.is_absolute():
        target_cwd = Path.cwd() / target_cwd

    if args.print_config:
        print(json.dumps({"config_path": str(cfg_path), "agent_home": str(agent_home),
                          "effective_interactions": count, **cfg}, indent=2))
        return 0

    # --all: just the N newest paths of the resolved folder
    if args.all:
        files, lookup = collect_candidates(agent_home, target_cwd)
        if args.strict and lookup not in ("encoded", "header-match"):
            print(f"[FAIL] no sessions for cwd={target_cwd} under {agent_home}/sessions "
                  f"(would fall back to {lookup}; suppressed by --strict)", file=sys.stderr)
            return 1
        if not files:
            print(f"[FAIL] no session files for cwd={target_cwd} under {agent_home}/sessions "
                  f"(lookup {lookup})", file=sys.stderr)
            return 1
        ordered = sorted(files, key=lambda p: (p.stat().st_mtime, p.name), reverse=True)
        for path in ordered[: max(args.all, 1)]:
            print(path)
        return 0

    if args.strict:
        _files, lookup = collect_candidates(agent_home, target_cwd)
        if lookup not in ("encoded", "header-match"):
            print(f"[FAIL] no sessions for cwd={target_cwd} under {agent_home}/sessions "
                  f"(would fall back to {lookup}; suppressed by --strict)", file=sys.stderr)
            return 1

    if args.session:
        session = Path(args.session).expanduser()
    elif args.session_id:
        session = find_session(agent_home, args.session_id)
    elif cfg.get("session"):
        session = Path(str(cfg["session"])).expanduser()
    else:
        session = find_session(agent_home, None)

    if not session.is_file():
        raise SystemExit(f"[FAIL] no such session file: {session}")

    header = read_header(session)
    session_id = header.get("id") or id_from_name(session)

    interactions = read_interactions(session) if count > 0 else []
    picks = interactions[-count:] if count > 0 else []
    first_index = len(interactions) - len(picks) + 1 if picks else 0

    def render(current: list[dict]) -> str:
        if not current:
            return ""
        if args.text_only or cfg.get("header_style") == "plain":
            return render_text(current)
        start = len(interactions) - len(current) + 1
        return render_markdown(current, len(interactions), timestamps, start)

    body = render(picks)
    if args.max_chars and args.max_chars > 0 and body:
        while len(picks) > 1 and len(body) > args.max_chars:
            picks = picks[1:]
            body = render(picks)
        if len(body) > args.max_chars:
            body = "…[truncated]\n" + body[-args.max_chars:]
        first_index = len(interactions) - len(picks) + 1 if picks else 0

    if args.json:
        payload = {
            "id": session_id,
            "path": str(session),
            "cwd": header.get("cwd"),
            "timestamp": header.get("timestamp"),
            "agent_home": str(agent_home),
            "interactions_in_session": len(interactions) if count > 0 else None,
            "interactions_requested": count,
            "interactions": [
                {"index": first_index + i, "user": p["user"], "assistant": p.get("assistant")}
                for i, p in enumerate(picks)
            ] if picks else [],
        }
        text = json.dumps(payload, indent=2) + "\n"
    elif args.id_only:
        text = session_id + "\n"
    elif args.path_only:
        text = str(session) + "\n"
    else:
        head = f"session: {session_id}\npath:    {session}\n"
        text = head + ("\n" + body if body else "")

    sys.stdout.write(text)
    sys.stdout.flush()

    if args.copy:
        engine = copy_to_clipboard(text)
        print(f"[copied via {engine}]" if engine else "[FAIL] no clipboard tool (wl-copy/xclip/xsel)",
              file=sys.stderr)
        if not engine:
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
