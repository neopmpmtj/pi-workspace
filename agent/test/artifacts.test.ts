// Tests for the artifacts registry (agent/scripts/artifacts.ts).
//
// Every test runs against a throwaway root (PI_ARTIFACTS_DIR), so the real tree is
// never touched. The rules under test are the ones the slash commands promise:
// kind follows the file type, save moves, a file already in the tree is registered,
// the same content twice is refused, and a description is mandatory.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { agents, artifactsRoot, kindOf, list, save } from "../scripts/artifacts.ts";

const wav = (file: string, seconds = 0.05): void => {
  const rate = 8000;
  const frames = Math.round(rate * seconds);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(4000 * Math.sin(i / 4)), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
};

const root = (): string => mkdtempSync(path.join(tmpdir(), "artifacts-test-"));
const scratch = (name: string, text = "x"): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "artifacts-src-"));
  const file = path.join(dir, name);
  if (text === "x") wav(file);
  else writeFileSync(file, text);
  return file;
};

test("kind follows the file type", () => {
  assert.equal(kindOf("a.WAV"), "tones-and-sounds");
  assert.equal(kindOf("a.opus"), "tones-and-sounds");
  assert.equal(kindOf("shot.PNG"), "images");
  assert.equal(kindOf("clip.mp4"), "videos");
  assert.equal(kindOf("notes.md"), "documents");
  assert.equal(kindOf("blob.bin"), "other");
});

test("save moves the file into <agent>/<kind> and indexes it twice", () => {
  const dir = root();
  const file = scratch("ding.wav");
  const result = save({ file, description: "a ding", agent: "audio-creator", root: dir });
  const target = path.join(dir, "audio-creator", "tones-and-sounds", "ding.wav");
  assert.equal(result.status, "saved");
  assert.equal(result.row.path, target);
  assert.equal(existsSync(file), false, "source left behind after a move");
  assert.match(result.row.probe ?? "", /8000 Hz/);

  assert.equal(list({ root: dir }).length, 1);
  assert.deepEqual(
    agents(dir).map((a) => [a.agent, Number(a.count)]),
    [["audio-creator", 1]],
  );
  assert.equal(readFileSync(target).length, result.row.bytes);
});

test("--copy keeps the original", () => {
  const dir = root();
  const file = scratch("keep.wav");
  const result = save({ file, description: "kept", agent: "cos", root: dir, copy: true });
  assert.equal(result.status, "saved");
  assert.equal(existsSync(file), true);
  assert.notEqual(result.row.path, file);
});

test("a file already inside the tree is registered, not moved", () => {
  const dir = root();
  const dirTarget = path.join(dir, "cos", "tones-and-sounds");
  mkdirSync(dirTarget, { recursive: true });
  const inPlace = path.join(dirTarget, "manual.wav");
  wav(inPlace);
  const result = save({ file: inPlace, description: "dropped in by hand", agent: "cos", root: dir });
  assert.equal(result.status, "registered");
  assert.equal(result.row.path, inPlace);
  assert.equal(existsSync(inPlace), true);
});

test("the same content twice is refused, per agent", () => {
  const dir = root();
  const first = save({ file: scratch("a.wav"), description: "first", agent: "cos", root: dir });
  const again = save({ file: scratch("b.wav"), description: "second", agent: "cos", root: dir });
  assert.equal(again.status, "duplicate");
  assert.equal(again.row.path, first.row.path);
  assert.equal(list({ root: dir }).length, 1);

  const other = save({ file: first.row.path, description: "other agent", agent: "audio-creator", root: dir });
  assert.equal(other.status, "saved");
  assert.equal(list({ root: dir }).length, 2);
});

test("a description is mandatory and search spans every agent", () => {
  const dir = root();
  assert.throws(() => save({ file: scratch("x.wav"), description: "  ", agent: "cos", root: dir }), /--description/);
  save({ file: scratch("bell.wav"), description: "four bell dings", agent: "audio-creator", root: dir, tags: "bell,ding" });
  save({ file: scratch("note.md", "hello"), description: "a note", agent: "cos", root: dir });
  assert.equal(list({ root: dir, search: "bell" }).length, 1);
  assert.equal(list({ root: dir, search: "ding" }).length, 1, "tags are searchable");
  assert.equal(list({ root: dir, agent: "cos" }).length, 1);
  assert.equal(list({ root: dir, kind: "documents" }).length, 1);
});

test("the root index and the agent index agree", () => {
  const dir = root();
  save({ file: scratch("one.wav"), description: "one", agent: "cos", root: dir });
  save({ file: scratch("two.wav", "text"), description: "two", agent: "audio-creator", root: dir });
  const all = list({ root: dir, limit: 50 });
  assert.equal(all.length, 2);
  assert.deepEqual(
    agents(dir).map((a) => a.agent),
    ["audio-creator", "cos"],
  );
  rmSync(dir, { recursive: true, force: true });
  assert.equal(artifactsRoot().endsWith("artifacts"), true);
});

test("a fixed output path re-rendered with new content updates its row", () => {
  const dir = root();
  const dirTarget = path.join(dir, "audio-creator", "tones-and-sounds");
  mkdirSync(dirTarget, { recursive: true });
  const out = path.join(dirTarget, "cue.wav");

  wav(out, 0.05);
  const first = save({ file: out, description: "4 dings at 2.637 kHz", agent: "audio-creator", root: dir });
  assert.equal(first.status, "registered");

  wav(out, 0.20); // same path, different sound
  const second = save({ file: out, description: "2 dings at 3.1 kHz", agent: "audio-creator", root: dir });
  assert.equal(second.status, "updated", "not a UNIQUE-path crash, not a stale row");
  assert.equal(second.row.id, first.row.id, "same row follows the file");
  assert.equal(second.row.description, "2 dings at 3.1 kHz");
  assert.notEqual(second.row.sha256, first.row.sha256);
  assert.equal(list({ root: dir }).length, 1);
  assert.equal(Number(agents(dir)[0].count), 1);
});
