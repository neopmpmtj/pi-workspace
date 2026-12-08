#!/usr/bin/env python3
"""The mirror is a byte copy of the session JSONL, in the same relative folder."""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import tui_session_mirror as mirror  # noqa: E402

SID_A = "01a254fb-1111-4111-8111-111111111111"
SID_B = "01a254fc-2222-4222-8222-222222222222"
UNKNOWN = "01a254fd-3333-4333-8333-333333333333"


def line(obj: dict) -> str:
    return json.dumps(obj) + "\n"


def session_file(agent_home: Path, cwd: Path, session_id: str, body: list[dict]) -> Path:
    folder = agent_home / "sessions" / mirror.encode_cwd(cwd)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"2026-12-08T09-00-00-000Z_{session_id}.jsonl"
    header = {
        "type": "session",
        "version": 3,
        "id": session_id,
        "timestamp": "2026-12-08T09:00:00.000Z",
        "cwd": str(cwd.resolve()),
    }
    path.write_text("".join(line(obj) for obj in [header, *body]), encoding="utf-8")
    return path


def user(text: str) -> dict:
    return {
        "type": "message",
        "timestamp": "2026-12-08T09:01:00.000Z",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
    }


ENV_KEYS = (mirror.OUT_DIR_ENV, mirror.LOCAL_ENV, mirror.DRIVE_ENV, mirror.DRIVE_FOLDER_ENV)


def clear_env():
    previous = {key: os.environ.pop(key, None) for key in ENV_KEYS}
    return previous


def restore_env(previous: dict):
    for key, value in previous.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


class FakeGog:
    """In-memory Drive: search, mkdir, upload. Trash is `remove(name)`."""

    def __init__(self, fail_first: int = 0):
        self.calls: list[list[str]] = []
        self.fail_first = fail_first
        self.tree: dict[str, list[dict]] = {"root": []}
        self.n = 0
        self.folders = 0

    def __call__(self, argv: list[str]) -> dict:
        self.calls.append(list(argv))
        if self.fail_first > 0:
            self.fail_first -= 1
            raise SystemExit("[FAIL] gog: boom")
        if argv[:2] == ["drive", "search"]:
            return {"result": self._search(argv[2])}
        if argv[:2] == ["drive", "mkdir"]:
            parent = argv[argv.index("--parent") + 1] if "--parent" in argv else "root"
            name = argv[argv.index("--") + 1]
            self.folders += 1
            file_id = f"folder-{self.folders}"
            self.tree.setdefault(parent, []).append(
                {"id": file_id, "name": name, "mimeType": mirror.DRIVE_FOLDER_MIME})
            return {"id": file_id}
        if argv[:2] == ["drive", "upload"]:
            if "--replace" in argv:
                return {"id": argv[argv.index("--replace") + 1]}
            parent = argv[argv.index("--parent") + 1]
            name = argv[argv.index("--name") + 1]
            self.n += 1
            file_id = f"file-{self.n}"
            self.tree.setdefault(parent, []).append(
                {"id": file_id, "name": name, "mimeType": "application/octet-stream"})
            return {"id": file_id}
        raise AssertionError(f"unexpected gog call: {argv}")

    def _search(self, query: str) -> list[dict]:
        match = re.fullmatch(r"'([^']+)' in parents and name = '([^']+)'(?: and mimeType = '([^']+)')?", query)
        assert match, f"unparsed query: {query}"
        parent, name, mime = match.groups()
        want_folder = mime == mirror.DRIVE_FOLDER_MIME
        found = []
        for item in self.tree.get(parent, []):
            if item.get("name") != name:
                continue
            if want_folder and item.get("mimeType") != mirror.DRIVE_FOLDER_MIME:
                continue
            if not want_folder and item.get("mimeType") == mirror.DRIVE_FOLDER_MIME:
                continue
            found.append(dict(item))
        return found

    def remove(self, name: str) -> None:
        """Simulate the user deleting a file or folder tree from Drive."""
        doomed = {name}
        for parent, items in self.tree.items():
            for item in list(items):
                if item.get("name") in doomed:
                    doomed.add(item["id"])
        for parent in self.tree:
            self.tree[parent] = [i for i in self.tree[parent] if i.get("name") not in doomed]

    def uploads(self) -> list[list[str]]:
        return [call for call in self.calls if call[:2] == ["drive", "upload"]]


class OutDirTests(unittest.TestCase):
    def test_tracked_config_has_no_home_path(self):
        raw = json.loads((Path(mirror.__file__).resolve().parent / "config.json").read_text(encoding="utf-8"))
        text = json.dumps(raw)
        self.assertNotIn("/home/", text)
        self.assertNotIn("out_dir", raw)
        self.assertNotIn("enabled", raw.get("tuiSessionMirrorDrive", {}))
        self.assertNotIn("tuiSessionMirrorLocal", raw)
        self.assertEqual(raw.get("tuiSessionMirrorDrive", {}).get("folderName"), "agent-sessions-mirror")

    def test_default_out_dir_uses_the_home_directory(self):
        self.assertEqual(
            mirror.default_out_dir(),
            Path.home() / ".pi" / "agent" / "agent-sessions-mirror",
        )

    def test_env_overrides_the_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            chosen = Path(tmp)
            previous = clear_env()
            os.environ[mirror.OUT_DIR_ENV] = str(chosen)
            try:
                self.assertEqual(mirror.resolve_out_dir(), chosen)
            finally:
                restore_env(previous)


class MirrorSessionTests(unittest.TestCase):
    def setUp(self):
        self._env = clear_env()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.agent = self.root / "agent"
        self.out = self.root / "mirror"
        self.cwd = self.root / "work"
        self.cwd.mkdir()
        self.body = [
            {"type": "message", "message": {"role": "system", "content": "SYSTEM_PROMPT_SECRET"}},
            user("hello from Pedro"),
            {"type": "message", "message": {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "THINKING_SECRET"},
                {"type": "text", "text": "hello from the agent"},
                {"type": "toolCall", "name": "wakeword", "arguments": {"action": "on"}},
            ]}},
            {"type": "message", "message": {"role": "toolResult", "toolName": "wakeword",
                                            "content": [{"type": "text", "text": "SECRET_TOOL_OUTPUT"}]}},
            {"type": "custom_message", "customType": "input-contains-path", "display": False, "content": "HIDDEN_CHECK"},
        ]
        self.source_a = session_file(self.agent, self.cwd, SID_A, self.body)
        self.source_b = session_file(self.agent, self.cwd, SID_B, [user("SESSION_B_ONLY")])
        os.utime(self.source_b, (self.source_a.stat().st_mtime + 10, self.source_a.stat().st_mtime + 10))

    def tearDown(self):
        self.tmp.cleanup()
        restore_env(self._env)

    def mirror_a(self):
        return mirror.mirror_session(SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd)

    def test_copy_matches_source_and_second_call_appends_nothing(self):
        first = self.mirror_a()
        copied = Path(first["path"])
        expected = self.out / mirror.encode_cwd(self.cwd) / self.source_a.name
        self.assertEqual(copied, expected)
        self.assertEqual(copied.read_bytes(), self.source_a.read_bytes())
        self.assertIn(b"SYSTEM_PROMPT_SECRET", copied.read_bytes())
        self.assertIn(b"THINKING_SECRET", copied.read_bytes())
        self.assertIn(b"SECRET_TOOL_OUTPUT", copied.read_bytes())
        self.assertIn(b"HIDDEN_CHECK", copied.read_bytes())
        snapshot = copied.read_bytes()

        second = self.mirror_a()
        self.assertEqual(second["appended"], 0)
        self.assertEqual(second["path"], first["path"])
        self.assertEqual(copied.read_bytes(), snapshot)
        self.assertFalse(second["rebuilt"])

    def test_two_sessions_keep_the_sessions_folder(self):
        first = self.mirror_a()
        other = mirror.mirror_session(SID_B, out_dir=self.out, agent_home=self.agent, cwd=self.cwd)
        self.assertEqual(Path(other["path"]).parent, Path(first["path"]).parent)
        self.assertEqual(Path(other["path"]).name, self.source_b.name)
        self.assertEqual(Path(first["path"]).read_bytes(), self.source_a.read_bytes())
        self.assertEqual(Path(other["path"]).read_bytes(), self.source_b.read_bytes())

    def test_live_picks_newest_matching_cwd(self):
        found = mirror.mirror_session(None, out_dir=self.out, agent_home=self.agent, cwd=self.cwd)
        self.assertEqual(found["session"], SID_B)
        self.assertEqual(Path(found["path"]).read_bytes(), self.source_b.read_bytes())

    def test_new_bytes_are_appended_once(self):
        first = self.mirror_a()
        extra = line(user("arrived later")).encode()
        with self.source_a.open("ab") as fh:
            fh.write(extra)
        second = self.mirror_a()
        self.assertEqual(second["appended"], len(extra))
        self.assertEqual(Path(second["path"]).read_bytes(), self.source_a.read_bytes())
        self.assertEqual(Path(second["path"]).read_bytes().count(b"arrived later"), 1)
        self.assertEqual(Path(second["path"]).read_bytes().count(b"hello from Pedro"), 1)
        self.assertGreater(second["offset"], first["offset"])

    def test_partial_tail_stays_identical(self):
        self.mirror_a()
        partial = b'{"type":"message","message":'
        with self.source_a.open("ab") as fh:
            fh.write(partial)
        held = self.mirror_a()
        self.assertEqual(held["appended"], len(partial))
        self.assertEqual(Path(held["path"]).read_bytes(), self.source_a.read_bytes())
        rest = b'{"role":"user","content":"tail"}}\n'
        with self.source_a.open("ab") as fh:
            fh.write(rest)
        done = self.mirror_a()
        self.assertEqual(done["appended"], len(rest))
        self.assertEqual(Path(done["path"]).read_bytes(), self.source_a.read_bytes())

    def test_shortened_source_rebuilds(self):
        first = self.mirror_a()
        self.assertGreater(first["offset"], 0)
        session_file(self.agent, self.cwd, SID_A, [user("only the short copy")])
        self.assertLess(self.source_a.stat().st_size, first["offset"])
        rebuilt = self.mirror_a()
        self.assertTrue(rebuilt["rebuilt"])
        self.assertEqual(Path(rebuilt["path"]).read_bytes(), self.source_a.read_bytes())
        self.assertEqual(Path(rebuilt["path"]).read_bytes().count(b"only the short copy"), 1)
        self.assertNotIn(b"hello from Pedro", Path(rebuilt["path"]).read_bytes())

    def test_unknown_id_fails(self):
        with self.assertRaises(SystemExit) as ctx:
            mirror.mirror_session(UNKNOWN, out_dir=self.out, agent_home=self.agent, cwd=self.cwd)
        self.assertIn("[FAIL]", str(ctx.exception))

    def test_second_source_leaves_the_session_file(self):
        first = self.mirror_a()
        snapshot = Path(first["path"]).read_bytes()
        extra = self.root / "reminders.jsonl"
        extra.write_text(line({"op": "add", "text": "buy milk"}), encoding="utf-8")
        added = mirror.mirror_append(
            "reminders",
            extra,
            out_dir=self.out,
            relative=Path("decision-nodes/reminder/reminders.jsonl"),
        )
        self.assertEqual(Path(first["path"]).read_bytes(), snapshot)
        self.assertEqual(Path(added["path"]).read_bytes(), extra.read_bytes())
        self.assertEqual(Path(added["path"]).parent.name, "reminder")

    def test_list_writes_nothing(self):
        first = self.mirror_a()
        snapshot = Path(first["path"]).read_bytes()
        state_snapshot = (self.out / ".state.json").read_bytes()
        rows = mirror.list_mirrors(self.out)
        self.assertEqual(rows[0]["behind"], 0)
        self.assertEqual(Path(first["path"]).read_bytes(), snapshot)
        self.assertEqual((self.out / ".state.json").read_bytes(), state_snapshot)

    def test_both_sinks_off_fails(self):
        with self.assertRaises(SystemExit) as ctx:
            mirror.mirror_session(
                SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
                local=False, drive=False,
            )
        self.assertIn("[FAIL]", str(ctx.exception))

    def test_drive_off_makes_no_gog_call(self):
        gog = FakeGog()
        mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=False, gog_run=gog,
        )
        self.assertEqual(gog.calls, [])

    def test_first_drive_run_uploads_even_when_local_is_caught_up(self):
        self.mirror_a()
        gog = FakeGog()
        result = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(result["appended"], 0)
        self.assertGreater(len(gog.uploads()), 0)
        self.assertEqual(result["driveFileId"], "file-1")

    def test_quiet_second_drive_run_makes_no_gog_call(self):
        gog = FakeGog()
        first = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        n_uploads = len(gog.uploads())
        calls = len(gog.calls)
        self.assertGreater(n_uploads, 0)
        second = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(second["appended"], 0)
        self.assertEqual(len(gog.uploads()), n_uploads)
        self.assertEqual(len(gog.calls), calls)
        self.assertEqual(second.get("driveFileId"), first["driveFileId"])

    def test_new_bytes_replace_stored_drive_id(self):
        gog = FakeGog()
        first = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        file_id = first["driveFileId"]
        n_uploads = len(gog.uploads())
        extra = line(user("arrived later")).encode()
        with self.source_a.open("ab") as fh:
            fh.write(extra)
        second = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(len(gog.uploads()), n_uploads + 1)
        self.assertIn("--replace", gog.uploads()[-1])
        self.assertIn(file_id, gog.uploads()[-1])
        self.assertEqual(second["driveFileId"], file_id)

    def test_deleted_drive_file_is_recreated_on_a_quiet_run(self):
        os.environ[mirror.DRIVE_VERIFY_ENV] = "0"
        self.addCleanup(os.environ.pop, mirror.DRIVE_VERIFY_ENV, None)
        gog = FakeGog()
        first = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        gog.remove(Path(first["path"]).name)
        uploads = len(gog.uploads())
        second = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(second["appended"], 0)
        self.assertEqual(len(gog.uploads()), uploads + 1)
        self.assertIn("--parent", gog.uploads()[-1])
        self.assertNotEqual(second["driveFileId"], first["driveFileId"])

    def test_deleted_drive_folder_tree_is_rebuilt(self):
        os.environ[mirror.DRIVE_VERIFY_ENV] = "0"
        self.addCleanup(os.environ.pop, mirror.DRIVE_VERIFY_ENV, None)
        gog = FakeGog()
        mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        gog.remove("agent-sessions-mirror")
        uploads = len(gog.uploads())
        second = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(second["appended"], 0)
        self.assertEqual(len(gog.uploads()), uploads + 1)
        rebuilt = [call[call.index("--") + 1] for call in gog.calls if call[:2] == ["drive", "mkdir"]]
        self.assertIn("agent-sessions-mirror", rebuilt)
        self.assertTrue(Path(second["path"]).is_file())

    def test_no_local_drive_writes_no_jsonl(self):
        gog = FakeGog()
        result = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            local=False, drive=True, gog_run=gog,
        )
        dest = self.out / mirror.encode_cwd(self.cwd) / self.source_a.name
        self.assertIsNone(result["path"])
        self.assertFalse(dest.exists())
        self.assertTrue((self.out / ".state.json").is_file())
        self.assertEqual(result["driveFileId"], "file-1")
        state = json.loads((self.out / ".state.json").read_text(encoding="utf-8"))
        entry = state[f"session:{SID_A}"]
        self.assertEqual(entry["driveFileId"], "file-1")
        self.assertEqual(entry["offset"], self.source_a.stat().st_size)
        self.assertNotIn("path", entry)
        mkdir_names = [call[call.index("--") + 1] for call in gog.calls if call[:2] == ["drive", "mkdir"]]
        self.assertEqual(mkdir_names[0], "agent-sessions-mirror")

    def test_drive_folder_overrides_the_default(self):
        gog = FakeGog()
        mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            local=False, drive=True, drive_folder="root/backups/tui", gog_run=gog,
        )
        mkdirs = [call for call in gog.calls if call[:2] == ["drive", "mkdir"]]
        mkdir_names = [call[call.index("--") + 1] for call in mkdirs]
        self.assertEqual(mkdir_names[:2], ["backups", "tui"])
        self.assertNotIn("--parent", mkdirs[0])
        self.assertIn("--parent", mkdirs[1])

    def test_drive_succeeds_after_two_gog_failures(self):
        gog = FakeGog(fail_first=2)
        result = mirror.mirror_session(
            SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
            drive=True, gog_run=gog,
        )
        self.assertEqual(len(gog.uploads()), 1)
        self.assertEqual(result["driveFileId"], "file-1")

    def test_drive_gives_up_after_three_gog_failures(self):
        gog = FakeGog(fail_first=99)
        with self.assertRaises(SystemExit) as ctx:
            mirror.mirror_session(
                SID_A, out_dir=self.out, agent_home=self.agent, cwd=self.cwd,
                drive=True, gog_run=gog,
            )
        self.assertIn("[FAIL]", str(ctx.exception))
        self.assertGreaterEqual(len(gog.calls), 3)
        state_path = self.out / ".state.json"
        if state_path.is_file():
            state = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertNotIn("driveFileId", state.get(f"session:{SID_A}", {}))


class DriveFolderTests(unittest.TestCase):
    def setUp(self):
        self._env = clear_env()

    def tearDown(self):
        restore_env(self._env)

    def test_default_is_agent_sessions_mirror_at_root(self):
        self.assertEqual(mirror.resolve_drive_folder(), ("agent-sessions-mirror",))
        self.assertEqual(mirror.drive_folder_segments("root/agent-sessions-mirror"), ("agent-sessions-mirror",))

    def test_flag_overrides_env_and_config(self):
        os.environ[mirror.DRIVE_FOLDER_ENV] = "from-env"
        cfg = {"tuiSessionMirrorDrive": {"folderName": "from-config"}}
        self.assertEqual(mirror.resolve_drive_folder("from-flag", cfg), ("from-flag",))
        self.assertEqual(mirror.resolve_drive_folder(None, cfg), ("from-env",))
        os.environ.pop(mirror.DRIVE_FOLDER_ENV)
        self.assertEqual(mirror.resolve_drive_folder(None, cfg), ("from-config",))


if __name__ == "__main__":
    unittest.main()
