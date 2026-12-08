#!/usr/bin/env python3
"""Copy a running pi session to an identical JSONL file under out_dir.

The mirror keeps the path the session has under sessions/:
  sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl
  -> <out_dir>/<encoded-cwd>/<timestamp>_<uuid>.jsonl

On demand only. New bytes are appended from the stored offset. A run with
nothing new leaves the mirror file untouched. mirror_append is the same
byte copy for a later gitignored file.

Local is on unless --no-local or TUI_SESSION_MIRROR_LOCAL=0. Drive is off
unless --drive or TUI_SESSION_MIRROR_DRIVE=1. Drive uploads through gog
using GOG_ACCOUNT; the token is assumed to already exist.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
CONFIG_PATH = HERE / "config.json"
DEFAULT_AGENT_HOME = Path.home() / ".pi" / "agent"
OUT_DIR_ENV = "TUI_SESSION_MIRROR_OUT_DIR"
LOCAL_ENV = "TUI_SESSION_MIRROR_LOCAL"
DRIVE_ENV = "TUI_SESSION_MIRROR_DRIVE"
DRIVE_FOLDER_ENV = "TUI_SESSION_MIRROR_DRIVE_FOLDER"
DEFAULT_DRIVE_FOLDER_NAME = "agent-sessions-mirror"
DRIVE_RETRIES = 3
SESSION_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,}$")
DRIVE_STATE_KEY = "_drive"

GogRun = Callable[[list[str]], dict]


def default_out_dir() -> Path:
    """Host-local default. The home directory is resolved when the script runs."""
    return Path.home() / ".pi" / "agent" / "agent-sessions-mirror"


def _section(raw: dict, key: str) -> dict:
    value = raw.get(key)
    return value if isinstance(value, dict) else {}


def _optional_bool(value, *, key: str) -> bool:
    if not isinstance(value, bool):
        raise SystemExit(f"[FAIL] {key} must be a boolean")
    return value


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
    local = _section(raw, "tuiSessionMirrorLocal")
    if "enabled" in local:
        cfg["tuiSessionMirrorLocal"] = {
            "enabled": _optional_bool(local["enabled"], key="tuiSessionMirrorLocal.enabled"),
        }
    drive = _section(raw, "tuiSessionMirrorDrive")
    drive_cfg: dict = {}
    if "enabled" in drive:
        drive_cfg["enabled"] = _optional_bool(drive["enabled"], key="tuiSessionMirrorDrive.enabled")
    folder_name = drive.get("folderName")
    if isinstance(folder_name, str) and folder_name.strip():
        drive_cfg["folderName"] = folder_name.strip()
    if drive_cfg:
        cfg["tuiSessionMirrorDrive"] = drive_cfg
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


def parse_env_flag(name: str) -> bool | None:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return None
    value = str(raw).strip().lower()
    if value in ("0", "false", "off", "no"):
        return False
    if value in ("1", "true", "on", "yes"):
        return True
    raise SystemExit(f"[FAIL] {name} must be 0 or 1: {raw}")


def section_enabled(cfg: dict, key: str, default: bool) -> bool:
    section = _section(cfg, key)
    if "enabled" not in section:
        return default
    return _optional_bool(section["enabled"], key=f"{key}.enabled")


def resolve_sinks(local: bool | None = None, drive: bool | None = None,
                  cfg: dict | None = None) -> tuple[bool, bool]:
    cfg = cfg or {}
    if local is None:
        env = parse_env_flag(LOCAL_ENV)
        local = section_enabled(cfg, "tuiSessionMirrorLocal", True) if env is None else env
    if drive is None:
        env = parse_env_flag(DRIVE_ENV)
        drive = section_enabled(cfg, "tuiSessionMirrorDrive", False) if env is None else env
    if not local and not drive:
        raise SystemExit("[FAIL] both local and drive sinks are off")
    return bool(local), bool(drive)


def drive_folder_segments(raw: str) -> tuple[str, ...]:
    """My Drive path. A leading 'root' is the Drive root, not a folder name."""
    if not isinstance(raw, str) or not raw.strip():
        raise SystemExit("[FAIL] drive folder is empty")
    parts = [part for part in raw.replace("\\", "/").split("/") if part and part != "."]
    if parts and parts[0].lower() == "root":
        parts = parts[1:]
    if not parts:
        raise SystemExit("[FAIL] drive folder is empty")
    for part in parts:
        if part == ".." or "/" in part or "\\" in part:
            raise SystemExit(f"[FAIL] bad drive folder: {raw}")
    return tuple(parts)


def drive_folder_name(cfg: dict | None = None) -> str:
    name = _section(cfg or {}, "tuiSessionMirrorDrive").get("folderName") or DEFAULT_DRIVE_FOLDER_NAME
    if not isinstance(name, str):
        raise SystemExit("[FAIL] tuiSessionMirrorDrive.folderName must be a string")
    name = name.strip()
    if not name:
        raise SystemExit("[FAIL] tuiSessionMirrorDrive.folderName is empty")
    return name


def resolve_drive_folder(explicit: str | None = None, cfg: dict | None = None) -> tuple[str, ...]:
    """--drive-folder, then TUI_SESSION_MIRROR_DRIVE_FOLDER, then config folderName, then agent-sessions-mirror."""
    if explicit is not None and str(explicit).strip():
        raw = str(explicit).strip()
    else:
        raw = os.environ.get(DRIVE_FOLDER_ENV, "").strip() or drive_folder_name(cfg)
    return drive_folder_segments(raw)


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


def gog_id(payload: object) -> str:
    if isinstance(payload, dict):
        for key in ("id", "fileId"):
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        for key in ("file", "result", "data"):
            nested = payload.get(key)
            if isinstance(nested, dict):
                return gog_id(nested)
    raise SystemExit(f"[FAIL] gog returned no file id: {payload}")


def run_gog(argv: list[str]) -> dict:
    account = os.environ.get("GOG_ACCOUNT", "").strip()
    if not account:
        raise SystemExit("[FAIL] GOG_ACCOUNT is not set")
    gog = shutil.which("gog")
    if not gog:
        raise SystemExit("[FAIL] gog is not on PATH")
    cmd = [gog, "--json", "--results-only", "--no-input", "-y", "-a", account, *argv]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, stdin=subprocess.DEVNULL, check=False)
    except OSError as exc:
        raise SystemExit(f"[FAIL] gog: {exc}")
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip().splitlines()
        tail = err[-1] if err else f"exit {proc.returncode}"
        raise SystemExit(f"[FAIL] gog: {tail}")
    text = (proc.stdout or "").strip()
    if not text:
        raise SystemExit("[FAIL] gog returned no JSON")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"[FAIL] gog: not JSON: {exc}")
    return payload if isinstance(payload, dict) else {"result": payload}


def _mkdir_argv(name: str, parent: str | None = None) -> list[str]:
    argv = ["drive", "mkdir"]
    if parent:
        argv.extend(["--parent", parent])
    argv.extend(["--", name])
    return argv


DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder"
DRIVE_ROOT = "root"


def _query_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("'", "\\'")


def drive_items(payload: object) -> list[dict]:
    """Whatever gog returned, the Drive records inside it."""
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in ("files", "items", "result", "data", "file"):
            value = payload.get(key)
            if isinstance(value, (list, dict)):
                found = drive_items(value)
                if found:
                    return found
    return []


def drive_find(gog_run: GogRun, parent_id: str | None, name: str, *, folder: bool) -> str | None:
    """Id of a live child with this name, or None. Trashed items never match.

    A live search, not a cached id: after the user deletes the folder in Drive, the old id
    still resolves through `drive get` (the trash flag is not exposed), so only a search tells
    the truth. It is also what lets a deleted tree rebuild itself on the next run.
    """
    parent = parent_id or DRIVE_ROOT
    query = f"'{_query_escape(parent)}' in parents and name = '{_query_escape(name)}'"
    if folder:
        query += f" and mimeType = '{DRIVE_FOLDER_MIME}'"
    for item in drive_items(gog_run(["drive", "search", query])):
        if not folder and item.get("mimeType") == DRIVE_FOLDER_MIME:
            continue
        file_id = item.get("id") or item.get("fileId")
        if isinstance(file_id, str) and file_id.strip():
            return file_id.strip()
    return None


DRIVE_VERIFY_ENV = "TUI_SESSION_MIRROR_DRIVE_VERIFY_S"
DRIVE_CACHE_TTL_S = 1800.0


def drive_cache_ttl() -> float:
    """How long a verified folder/file id is trusted without asking Drive (default 30 min)."""
    raw = os.environ.get(DRIVE_VERIFY_ENV, "").strip()
    if not raw:
        return DRIVE_CACHE_TTL_S
    try:
        return max(0.0, float(raw))
    except ValueError:
        return DRIVE_CACHE_TTL_S


def _cache_fresh(stamp: object) -> bool:
    try:
        return (time.time() - float(stamp)) < drive_cache_ttl()
    except (TypeError, ValueError):
        return False


def invalidate_drive_state(out_dir: Path) -> None:
    """Forget every cached Drive id, so the next attempt rebuilds the tree from the root."""
    state = load_state(out_dir)
    state.pop(DRIVE_STATE_KEY, None)
    for key, entry in state.items():
        if key.startswith("_") or not isinstance(entry, dict):
            continue
        for field in ("driveFileId", "driveFolderId", "driveVerifiedAt"):
            entry.pop(field, None)
    save_state(out_dir, state)


def ensure_drive_folders(relative: Path, *, out_dir: Path, folder_parts: tuple[str, ...],
                         gog_run: GogRun, use_cache: bool = True) -> str:
    """The leaf folder id. Cached ids are trusted until the TTL expires or a call fails."""
    relative = checked_relative(relative)
    parts = (*folder_parts, relative.parts[0])
    leaf_key = "/".join(parts)
    state = load_state(out_dir)
    drive = state.get(DRIVE_STATE_KEY) if isinstance(state.get(DRIVE_STATE_KEY), dict) else {}
    folders = drive.get("folders") if isinstance(drive.get("folders"), dict) else {}
    if use_cache and _cache_fresh(drive.get("verified_at")) and isinstance(folders.get(leaf_key), str):
        return str(folders[leaf_key])

    rebuilt: dict[str, str] = {}
    parent_id = None
    for part in parts:
        parent_id = (drive_find(gog_run, parent_id, part, folder=True)
                     or gog_id(gog_run(_mkdir_argv(part, parent_id))))
        rebuilt["/".join(parts[: len(rebuilt) + 1])] = parent_id
    if not isinstance(parent_id, str) or not parent_id.strip():
        raise SystemExit("[FAIL] drive folder id missing")
    state = load_state(out_dir)
    drive = state.get(DRIVE_STATE_KEY) if isinstance(state.get(DRIVE_STATE_KEY), dict) else {}
    drive["folders"] = rebuilt
    drive["path"] = "/".join(folder_parts)
    drive["verified_at"] = time.time()
    state[DRIVE_STATE_KEY] = drive
    save_state(out_dir, state)
    return parent_id


def with_drive_retries(fn):
    """Run fn up to DRIVE_RETRIES times. SystemExit from gog is retried; the last one wins."""
    last: BaseException | None = None
    for attempt in range(1, DRIVE_RETRIES + 1):
        try:
            return fn()
        except SystemExit as exc:
            last = exc
            if attempt >= DRIVE_RETRIES:
                raise
    raise last or SystemExit("[FAIL] drive retries exhausted")


def _upload_once(source_id: str, source_path: Path, *, out_dir: Path, relative: Path,
                 folder_parts: tuple[str, ...], gog_run: GogRun, force: bool,
                 use_cache: bool) -> dict:
    state = load_state(out_dir)
    entry = dict(state.get(source_id) or {}) if isinstance(state.get(source_id), dict) else {}
    stored_id = entry.get("driveFileId")
    stored = stored_id.strip() if isinstance(stored_id, str) else ""
    folder_id = ensure_drive_folders(relative, out_dir=out_dir, folder_parts=folder_parts,
                                     gog_run=gog_run, use_cache=use_cache)
    name = relative.name

    if force and stored:
        # One request on the happy path; a dead id raises and the caller rebuilds.
        gog_run(["drive", "upload", str(source_path), "--replace", stored, "--name", name])
        file_id = stored
    elif not force and stored and _cache_fresh(entry.get("driveVerifiedAt")):
        # Nothing new and the id was confirmed recently: no request at all.
        file_id = stored
    else:
        existing = drive_find(gog_run, folder_id, name, folder=False)
        if existing and force:
            gog_run(["drive", "upload", str(source_path), "--replace", existing, "--name", name])
            file_id = existing
        elif existing:
            file_id = existing
        else:
            payload = gog_run(["drive", "upload", str(source_path), "--parent", folder_id, "--name", name])
            file_id = gog_id(payload)

    state = load_state(out_dir)
    entry = dict(state.get(source_id) or {}) if isinstance(state.get(source_id), dict) else {}
    entry["driveFileId"] = file_id
    entry["driveFolderId"] = folder_id
    entry["driveVerifiedAt"] = time.time()
    state[source_id] = entry
    save_state(out_dir, state)
    return {"driveFileId": file_id, "driveFolderId": folder_id}


def upload_drive(source_id: str, source_path: Path, *, out_dir: Path, relative: Path,
                 folder_parts: tuple[str, ...], gog_run: GogRun, force: bool = True) -> dict:
    """Make the Drive copy match the local one. force=False only locates it.

    Cached ids are used first (cheap). Anything that fails drops the cache and retries once
    from the Drive root, which is what recreates a file or folder the user deleted.
    """
    relative = checked_relative(relative)
    try:
        return _upload_once(source_id, source_path, out_dir=out_dir, relative=relative,
                            folder_parts=folder_parts, gog_run=gog_run, force=force,
                            use_cache=True)
    except SystemExit:
        invalidate_drive_state(out_dir)
        return _upload_once(source_id, source_path, out_dir=out_dir, relative=relative,
                            folder_parts=folder_parts, gog_run=gog_run, force=True,
                            use_cache=False)


def mirror_append(source_id: str, source_path: Path, *, out_dir: Path, relative: Path,
                  write_local: bool = True, persist: bool = True) -> dict:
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
    if write_local:
        for key, other in state.items():
            if key == source_id or key.startswith("_") or not isinstance(other, dict) or not other.get("path"):
                continue
            if Path(str(other["path"])).resolve() == dest:
                raise SystemExit(f"[FAIL] mirror path already used by {key}: {dest}")

    size = source_path.stat().st_size
    rebuilt = stored_offset > size
    offset = 0 if rebuilt else stored_offset
    dest_size = dest.stat().st_size if write_local and dest.is_file() else None
    dest_mismatch = write_local and dest_size is not None and dest_size != offset

    if write_local and (rebuilt or dest_size is None or dest_mismatch):
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(source_path.read_bytes())
        new_offset = dest.stat().st_size
        appended = new_offset if rebuilt else max(0, new_offset - offset)
        wrote = True
    elif write_local:
        with source_path.open("rb") as fh:
            fh.seek(offset)
            data = fh.read()
        new_offset = offset + len(data)
        appended = len(data)
        wrote = bool(data)
        if data:
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("ab") as fh:
                fh.write(data)
    else:
        appended = max(0, size - offset)
        new_offset = size
        wrote = False

    new_entry = {
        "offset": new_offset,
        "source": str(source_path),
    }
    if write_local:
        new_entry["path"] = str(dest)
    for key in ("driveFileId", "driveFolderId"):
        if entry.get(key):
            new_entry[key] = entry[key]

    if persist and (new_offset != stored_offset or rebuilt or wrote):
        state[source_id] = new_entry
        save_state(root, state)

    return {
        "source_id": source_id,
        "path": str(dest) if write_local else None,
        "appended": appended,
        "offset": new_offset,
        "total": new_offset,
        "rebuilt": rebuilt,
        "created_out_dir": created,
        "entry": new_entry,
    }


def _persist_session_entry(out_dir: Path, source_id: str, entry: dict, drive_ids: dict | None) -> None:
    state = load_state(out_dir)
    stored = dict(state.get(source_id) or {}) if isinstance(state.get(source_id), dict) else {}
    stored.update(entry)
    if drive_ids:
        stored["driveFileId"] = drive_ids["driveFileId"]
        stored["driveFolderId"] = drive_ids["driveFolderId"]
    if "path" not in entry:
        stored.pop("path", None)
    state[source_id] = stored
    save_state(out_dir, state)


def mirror_session(session_id: str | None = None, *, out_dir: Path | None = None,
                   cwd: Path | None = None, agent_home: Path | None = None,
                   local: bool | None = None, drive: bool | None = None,
                   drive_folder: str | None = None, gog_run: GogRun | None = None,
                   cfg: dict | None = None) -> dict:
    if session_id is not None and (not isinstance(session_id, str) or not SESSION_ID_RE.fullmatch(session_id)):
        raise SystemExit(f"[FAIL] bad session id: {session_id}")
    agent_home = Path(agent_home) if agent_home else DEFAULT_AGENT_HOME
    cwd = Path(cwd) if cwd else Path.cwd()
    if not cwd.is_absolute():
        cwd = Path.cwd() / cwd
    cfg = cfg if cfg is not None else load_config()
    if out_dir is None:
        out_dir = resolve_out_dir(cfg=cfg)
    else:
        out_dir = resolve_out_dir(out_dir)
    local, drive = resolve_sinks(local, drive, cfg)
    folder_parts = resolve_drive_folder(drive_folder, cfg)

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

    source_key = f"session:{sid}"
    result = mirror_append(
        source_key,
        source,
        out_dir=out_dir,
        relative=relative,
        write_local=local,
        persist=not drive,
    )
    drive_ids = None
    drive_file_id = None
    if drive:
        runner = gog_run or run_gog
        state = load_state(out_dir)
        entry = state.get(source_key) if isinstance(state.get(source_key), dict) else {}
        stored_id = entry.get("driveFileId")
        has_file = isinstance(stored_id, str) and bool(stored_id.strip())
        force = bool(result["appended"] or result["rebuilt"] or not has_file)
        drive_ids = with_drive_retries(lambda: upload_drive(
            source_key,
            source,
            out_dir=out_dir,
            relative=relative,
            folder_parts=folder_parts,
            gog_run=runner,
            force=force,
        ))
        drive_file_id = drive_ids["driveFileId"]
        _persist_session_entry(out_dir, source_key, result["entry"], drive_ids)

    payload = {
        "session": sid,
        "path": result["path"],
        "appended": result["appended"],
        "offset": result["offset"],
        "total": result["total"],
        "rebuilt": result["rebuilt"],
        "created_out_dir": result["created_out_dir"],
        "local": local,
        "drive": drive,
    }
    if drive_file_id:
        payload["driveFileId"] = drive_file_id
    return payload


def list_mirrors(out_dir: Path) -> list[dict]:
    state_path = Path(out_dir) / ".state.json"
    if not state_path.is_file():
        return []
    rows = []
    for key, entry in sorted(load_state(Path(out_dir)).items()):
        if key.startswith("_") or not isinstance(entry, dict):
            continue
        offset = int(entry.get("offset") or 0)
        source = entry.get("source")
        behind = None
        if isinstance(source, str) and Path(source).is_file():
            behind = max(0, Path(source).stat().st_size - offset)
        row = {
            "id": key,
            "path": entry.get("path"),
            "offset": offset,
            "behind": behind,
        }
        if entry.get("driveFileId"):
            row["driveFileId"] = entry["driveFileId"]
        rows.append(row)
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="tui_session_mirror.py",
        description="Copy a pi session to an identical JSONL under out_dir, and optionally to Drive. No flags means --live.",
    )
    ap.add_argument("--live", action="store_true", help="mirror the newest session for --cwd")
    ap.add_argument("--session-id", help="mirror this session uuid")
    ap.add_argument("--out", help="output directory for this run (overrides TUI_SESSION_MIRROR_OUT_DIR)")
    ap.add_argument("--cwd", help="directory whose live session to mirror (default: $PWD)")
    ap.add_argument("--list", action="store_true", help="show mirrored sessions and bytes behind; write nothing")
    ap.add_argument("--json", action="store_true", help="print only JSON")
    ap.add_argument("--no-local", action="store_true", help="skip the local JSONL copy")
    ap.add_argument("--drive", action="store_true", help="upload the session JSONL through gog")
    ap.add_argument(
        "--drive-folder",
        help="Drive folder under My Drive root (default: agent-sessions-mirror). "
             "A leading root/ is the Drive root.",
    )
    args = ap.parse_args(argv)

    cfg = load_config()
    out_dir = resolve_out_dir(args.out, cfg)

    if args.list:
        rows = list_mirrors(out_dir)
        if args.json:
            sys.stdout.write(json.dumps(rows, indent=2) + "\n")
        else:
            for row in rows:
                behind = "unknown" if row["behind"] is None else str(row["behind"])
                extra = f"\tdrive {row['driveFileId']}" if row.get("driveFileId") else ""
                print(f"{row['id']}\t{row['path']}\tbehind {behind}{extra}")
        return 0

    result = mirror_session(
        args.session_id,
        out_dir=out_dir,
        cwd=Path(args.cwd).expanduser() if args.cwd else None,
        local=False if args.no_local else None,
        drive=True if args.drive else None,
        drive_folder=args.drive_folder,
        cfg=cfg,
    )
    if args.json:
        sys.stdout.write(json.dumps(result, indent=2) + "\n")
    else:
        print(f"session: {result['session']}")
        if result.get("path"):
            print(f"path: {result['path']}")
        print(f"appended: {result['appended']}")
        print(f"offset: {result['offset']}")
        print(f"total: {result['total']}")
        if result.get("driveFileId"):
            print(f"drive: {result['driveFileId']}")
        if result["rebuilt"]:
            print("rebuilt: true")
        if result["created_out_dir"]:
            print(f"created out_dir: {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
