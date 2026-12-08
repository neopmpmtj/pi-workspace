#!/usr/bin/env python3
"""The mirror is a byte copy of the session JSONL, in the same relative folder."""

from __future__ import annotations

import json
import os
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


class OutDirTests(unittest.TestCase):
    def test_tracked_config_has_no_home_path(self):
        text = (Path(mirror.__file__).resolve().parent / "config.json").read_text(encoding="utf-8")
        self.assertNotIn("/home/", text)
        self.assertNotIn("out_dir", json.loads(text))

    def test_default_out_dir_uses_the_home_directory(self):
        self.assertEqual(
            mirror.default_out_dir(),
            Path.home() / ".pi" / "agent" / "agent-sessions-mirror",
        )

    def test_env_overrides_the_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            chosen = Path(tmp)
            previous = os.environ.get(mirror.OUT_DIR_ENV)
            os.environ[mirror.OUT_DIR_ENV] = str(chosen)
            try:
                self.assertEqual(mirror.resolve_out_dir(), chosen)
            finally:
                if previous is None:
                    os.environ.pop(mirror.OUT_DIR_ENV, None)
                else:
                    os.environ[mirror.OUT_DIR_ENV] = previous


class MirrorSessionTests(unittest.TestCase):
    def setUp(self):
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


if __name__ == "__main__":
    unittest.main()
