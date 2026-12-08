#!/usr/bin/env python3
"""Copy a running pi session to an identical JSONL file under out_dir.

The mirror keeps the path the session has under sessions/:
  sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl
  -> <out_dir>/<encoded-cwd>/<timestamp>_<uuid>.jsonl

On demand only. New bytes are appended from the stored offset. A run with
nothing new leaves the mirror file untouched. mirror_append is the same
byte copy for a later gitignored file.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONFIG_PATH = HERE / "config.json"
DEFAULT_AGENT_HOME = Path.home() / ".pi" / "agent"
OUT_DIR_ENV = "TUI_SESSION_MIRROR_OUT_DIR"
SESSION_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,}$")


def default_out_dir() -> Path:
    """Host-local default. The home directory is resolved when the script runs."""
    return Path.home() / ".pi" / "agent" / "agent-sessions-mirror"


def load_config(path: Path | None = None) -> dict:
    path = path or CONFIG_PATH
    cfg: dict = {}
    if not path.exists():
        return cfg
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(f"[FAIL] {path}: {exc}")
    if not isinstance(raw, dict):
        raise SystemExit(f"[FAIL] {path}: not a JSON object")
    out_dir = raw.get("out_dir")
    if isinstance(out_dir, str) and out_dir.strip():
        cfg["out_dir"] = out_dir
    return cfg


def resolve_out_dir(explicit: Path | str | None = None, cfg: dict | None = None) -> Path:
    """--out, then TUI_SESSION_MIRROR_OUT_DIR, then config out_dir, then the home default."""
    if explicit is not None and str(explicit).strip():
        chosen: str | None = str(explicit)
    else:
        chosen = os.environ.get(OUT_DIR_ENV) or (cfg or {}).get("out_dir")
    if not chosen:
        return default_out_dir()
    path = Path(chosen).expanduser()
    if not path.is_absolute():
        raise SystemExit(f"[FAIL] out_dir must be absolute: {path}")
    return path


def encode_cwd(cwd: Path) -> str:
    """Mirror pi's session-directory encoding."""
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
    try:
        with path.open("rb") as fh:
            line = fh.readline(1024 * 1024)
    except OSError:
        return {}
    line = line.strip()
    if not line:
        return {}
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        return {}
    return obj if isinstance(obj, dict) else {}


def find_session(agent_home: Path, cwd: Path, session_id: str | None) -> Path:
    root = agent_home / "sessions"
    if session_id:
        if not root.is_dir():
            raise SystemExit(f"[FAIL] no session file with id {session_id} under {root}")
        matches = []
        for path in root.glob(f"*/*_{session_id}.jsonl"):
            if read_header(path).get("id") == session_id:
                matches.append(path)
        if not matches:
            raise SystemExit(f"[FAIL] no session file with id {session_id} under {root}")
        if len(matches) > 1:
            raise SystemExit(f"[FAIL] more than one session file with id {session_id}")
        return matches[0]

    folder = root / encode_cwd(cwd)
    if not folder.is_dir():
        raise SystemExit(f"[FAIL] no sessions for cwd={cwd} under {root}")
    try:
        wanted = str(cwd.resolve())
    except OSError:
        wanted = str(cwd)
    matching = [path for path in folder.glob("*.jsonl") if read_header(path).get("cwd") == wanted]
    if not matching:
        raise SystemExit(f"[FAIL] no session file whose header cwd is {wanted}")
    return max(matching, key=lambda path: (path.stat().st_mtime, path.name))


def checked_relative(relative: Path) -> Path:
    relative = Path(relative)
    if relative.is_absolute() or ".." in relative.parts or relative.parts == ():
        raise SystemExit(f"[FAIL] bad mirror path: {relative}")
    return relative


def load_state(out_dir: Path) -> dict:
    path = out_dir / ".state.json"
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(f"[FAIL] {path}: {exc}")
    if not isinstance(data, dict):
        raise SystemExit(f"[FAIL] {path}: not a JSON object")
    return data


def save_state(out_dir: Path, state: dict) -> None:
    dest = out_dir / ".state.json"
    tmp = out_dir / ".state.json.tmp"
    tmp.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, dest)


def mirror_append(source_id: str, source_path: Path, *, out_dir: Path, relative: Path) -> dict:
    """Copy new bytes from source_path onto out_dir/relative."""
    source_path = Path(source_path)
    out_dir = Path(out_dir)
    relative = checked_relative(relative)
    if not out_dir.is_absolute():
        raise SystemExit(f"[FAIL] out_dir must be absolute: {out_dir}")
    created = not out_dir.is_dir()
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise SystemExit(f"[FAIL] cannot create out_dir {out_dir}: {exc}")
    if not source_path.is_file():
        raise SystemExit(f"[FAIL] no such source file: {source_path}")

    root = out_dir.resolve()
    dest = (root / relative).resolve()
    try:
        dest.relative_to(root)
    except ValueError:
        raise SystemExit(f"[FAIL] mirror path escapes out_dir: {dest}")

    state = load_state(root)
    entry = state.get(source_id) if isinstance(state.get(source_id), dict) else {}
    stored_offset = int(entry.get("offset") or 0)
    for key, other in state.items():
        if key == source_id or not isinstance(other, dict) or not other.get("path"):
            continue
        if Path(str(other["path"])).resolve() == dest:
            raise SystemExit(f"[FAIL] mirror path already used by {key}: {dest}")

    size = source_path.stat().st_size
    rebuilt = stored_offset > size
    offset = 0 if rebuilt else stored_offset
    with source_path.open("rb") as fh:
        fh.seek(offset)
        data = fh.read()
    new_offset = offset + len(data)

    if data or rebuilt:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if offset == 0 or rebuilt:
            dest.write_bytes(data)
        else:
            with dest.open("ab") as fh:
                fh.write(data)

    if new_offset != stored_offset or rebuilt or bool(data):
        state[source_id] = {
            "offset": new_offset,
            "path": str(dest),
            "source": str(source_path),
        }
        save_state(root, state)

    return {
        "source_id": source_id,
        "path": str(dest),
        "appended": len(data),
        "offset": new_offset,
        "total": new_offset,
        "rebuilt": rebuilt,
        "created_out_dir": created,
    }


def mirror_session(session_id: str | None = None, *, out_dir: Path | None = None,
                   cwd: Path | None = None, agent_home: Path | None = None) -> dict:
    if session_id is not None and (not isinstance(session_id, str) or not SESSION_ID_RE.fullmatch(session_id)):
        raise SystemExit(f"[FAIL] bad session id: {session_id}")
    agent_home = Path(agent_home) if agent_home else DEFAULT_AGENT_HOME
    cwd = Path(cwd) if cwd else Path.cwd()
    if not cwd.is_absolute():
        cwd = Path.cwd() / cwd
    if out_dir is None:
        out_dir = resolve_out_dir(cfg=load_config())
    else:
        out_dir = resolve_out_dir(out_dir)

    source = find_session(agent_home, cwd, session_id)
    header = read_header(source)
    sid = header.get("id") or session_id
    if not isinstance(sid, str) or not SESSION_ID_RE.fullmatch(sid):
        raise SystemExit(f"[FAIL] session file has no id: {source}")
    if session_id and sid != session_id:
        raise SystemExit(f"[FAIL] header id disagrees for {source}")

    sessions_root = (agent_home / "sessions").resolve()
    try:
        relative = source.resolve().relative_to(sessions_root)
    except ValueError:
        raise SystemExit(f"[FAIL] session is outside {sessions_root}: {source}")

    result = mirror_append(f"session:{sid}", source, out_dir=out_dir, relative=relative)
    return {
        "session": sid,
        "path": result["path"],
        "appended": result["appended"],
        "offset": result["offset"],
        "total": result["total"],
        "rebuilt": result["rebuilt"],
        "created_out_dir": result["created_out_dir"],
    }


def list_mirrors(out_dir: Path) -> list[dict]:
    state_path = Path(out_dir) / ".state.json"
    if not state_path.is_file():
        return []
    rows = []
    for key, entry in sorted(load_state(Path(out_dir)).items()):
        if not isinstance(entry, dict):
            continue
        offset = int(entry.get("offset") or 0)
        source = entry.get("source")
        behind = None
        if isinstance(source, str) and Path(source).is_file():
            behind = max(0, Path(source).stat().st_size - offset)
        rows.append({
            "id": key,
            "path": entry.get("path"),
            "offset": offset,
            "behind": behind,
        })
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="tui_session_mirror.py",
        description="Copy a pi session to an identical JSONL under out_dir. No flags means --live.",
    )
    ap.add_argument("--live", action="store_true", help="mirror the newest session for --cwd")
    ap.add_argument("--session-id", help="mirror this session uuid")
    ap.add_argument("--out", help="output directory for this run (overrides TUI_SESSION_MIRROR_OUT_DIR)")
    ap.add_argument("--cwd", help="directory whose live session to mirror (default: $PWD)")
    ap.add_argument("--list", action="store_true", help="show mirrored sessions and bytes behind; write nothing")
    ap.add_argument("--json", action="store_true", help="print only JSON")
    args = ap.parse_args(argv)

    out_dir = resolve_out_dir(args.out, load_config())

    if args.list:
        rows = list_mirrors(out_dir)
        if args.json:
            sys.stdout.write(json.dumps(rows, indent=2) + "\n")
        else:
            for row in rows:
                behind = "unknown" if row["behind"] is None else str(row["behind"])
                print(f"{row['id']}\t{row['path']}\tbehind {behind}")
        return 0

    result = mirror_session(
        args.session_id,
        out_dir=out_dir,
        cwd=Path(args.cwd).expanduser() if args.cwd else None,
    )
    if args.json:
        sys.stdout.write(json.dumps(result, indent=2) + "\n")
    else:
        print(f"session: {result['session']}")
        print(f"path: {result['path']}")
        print(f"appended: {result['appended']}")
        print(f"offset: {result['offset']}")
        print(f"total: {result['total']}")
        if result["rebuilt"]:
            print("rebuilt: true")
        if result["created_out_dir"]:
            print(f"created out_dir: {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
