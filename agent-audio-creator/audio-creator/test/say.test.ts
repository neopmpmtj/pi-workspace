// Integration tests for the phrase synthesizer (scripts/say.py).
//
// These call the real piper voice, so they take a second or two and are skipped when
// the model or binary is missing. The rules under test are the ones /say promises:
// the file exists and is a playable WAV, the name is derived from the phrase and the
// settings, the same phrase lands on the same name, and a different phrase does not.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const HOME = path.resolve(import.meta.dirname, "..");
const SAY = path.join(HOME, "scripts", "say.py");
const MODEL = path.join(process.env.HOME ?? "", ".local/share/piper-voices/en_US-lessac-medium.onnx");
const BIN = path.join(process.env.HOME ?? "", ".local/venvs/piper/bin/piper");
const ready = existsSync(SAY) && existsSync(MODEL) && existsSync(BIN);

/** A config that writes into the throwaway directory and skips ffmpeg, so tests are hermetic. */
const config = (dir: string): string => {
  const file = path.join(dir, "voice.config.py");
  if (!existsSync(file)) writeFileSync(file, `VOICE_DIR = ${JSON.stringify(dir)}\nLOUDNORM = False\n`);
  return file;
};

async function say(args: string[], dir: string): Promise<string> {
  const cfg = config(dir);
  const { stdout } = await run("python3", [SAY, "--config", cfg, ...args], { maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim().split("\n")[0] ?? "";
}

test("says a phrase into a playable WAV named after the text", { skip: ready ? false : "piper not installed" }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "say-test-"));
  try {
    const line = await say(["Welcome, enter your password"], dir);
    const file = line.split(":")[0] ?? "";
    assert.ok(existsSync(file), `expected ${file} to exist`);
    assert.match(path.basename(file), /^voice-welcome-enter-your-password-us-1\.05-[0-9a-f]{4}\.wav$/);
    const bytes = readFileSync(file);
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.match(line, /^\S+: \d+\.\d+s\s+voice=en_US-lessac-medium\s+engine=piper/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the same phrase reuses its name, a different phrase does not", { skip: ready ? false : "piper not installed" }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "say-test-"));
  try {
    const first = (await say(["Enter your password"], dir)).split(":")[0];
    const again = (await say(["Enter your password"], dir)).split(":")[0];
    const other = (await say(["Face not recognised"], dir)).split(":")[0];
    assert.equal(path.basename(first), path.basename(again), "same text and settings -> same file");
    assert.notEqual(path.basename(first), path.basename(other));
    assert.equal(readdirSync(dir).filter((f) => f.endsWith(".wav")).length, 2, "two distinct phrases, two files");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses empty text and an over-long phrase", { skip: ready ? false : "piper not installed" }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "say-test-"));
  try {
    const cfg = config(dir);
    await assert.rejects(run("python3", [SAY, "--config", cfg]), /nothing to say/);
    const long = "word ".repeat(60);
    await assert.rejects(run("python3", [SAY, "--config", cfg, long]), /limit 240/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
