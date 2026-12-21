import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { closeStore } from "../src/plans.ts";
import { JournalError, addEntry, day, formatToday, journalBlock, listEntries, openShift } from "../src/journal.ts";
import { runJournalCommand } from "../src/journal-commands.ts";

function store(): string {
  return mkdtempSync(path.join(tmpdir(), "journal-test-"));
}

function done(dir: string): void {
  closeStore(dir);
  rmSync(dir, { recursive: true, force: true });
}

test("a note is timestamped and listed for today", () => {
  const dir = store();
  try {
    addEntry("note", "started the truck", {}, dir);
    const entries = listEntries({ day: day(new Date().toISOString()), dir });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, "note");
    assert.equal(entries[0].text, "started the truck");
  } finally {
    done(dir);
  }
});

test("in opens a shift, out closes it, a second in refuses", () => {
  const dir = store();
  try {
    assert.equal(openShift(dir), null);
    assert.match(runJournalCommand(["in", "arrived", "at", "work"], dir), /Clocked in/);
    assert.ok(openShift(dir));
    assert.throws(() => runJournalCommand(["in"], dir), JournalError);
    assert.match(runJournalCommand(["out"], dir), /Clocked out/);
    assert.equal(openShift(dir), null);
    assert.throws(() => runJournalCommand(["out"], dir), JournalError);
  } finally {
    done(dir);
  }
});

test("today shows the shift and the entries", () => {
  const dir = store();
  try {
    runJournalCommand(["in"], dir);
    runJournalCommand(["add", "lunch"], dir);
    const text = formatToday(dir);
    assert.match(text, /Shift:/);
    assert.match(text, /lunch/);
  } finally {
    done(dir);
  }
});

test("an unknown verb is logged as a snippet, not refused", () => {
  const dir = store();
  try {
    assert.match(runJournalCommand(["truck", "is", "loaded"], dir), /Logged/);
    assert.equal(listEntries({ dir })[0].text, "truck is loaded");
  } finally {
    done(dir);
  }
});

test("the prompt block reports the open shift", () => {
  const dir = store();
  try {
    runJournalCommand(["in"], dir);
    assert.match(journalBlock(dir) ?? "", /Shift open since/);
  } finally {
    done(dir);
  }
});

test("a typed entry keeps its kind and ref through the file and the database", () => {
  const dir = store();
  try {
    addEntry("task", "pay the rent", { ref: "gog-task:abc", actor: "cos" }, dir);
    const first = listEntries({ dir })[0];
    assert.equal(first.kind, "task");
    assert.equal(first.ref, "gog-task:abc");
    closeStore(dir);
    rmSync(path.join(dir, "plans.sqlite"), { recursive: true, force: true });
    const rebuilt = listEntries({ dir })[0];
    assert.equal(rebuilt.kind, "task");
    assert.equal(rebuilt.ref, "gog-task:abc");
    const text = formatToday(dir);
    assert.match(text, /\[task\] pay the rent \(gog-task:abc\)/);
  } finally {
    done(dir);
  }
});

test("/journal add takes --kind and --ref; an unknown kind is refused", () => {
  const dir = store();
  try {
    assert.match(
      runJournalCommand(["add", "dentist", "--kind", "event", "--ref", "gcal:123"], dir, { actor: "cos" }),
      /Logged event/,
    );
    const entry = listEntries({ dir })[0];
    assert.equal(entry.kind, "event");
    assert.equal(entry.text, "dentist");
    assert.equal(entry.ref, "gcal:123");
    assert.throws(() => runJournalCommand(["add", "x", "--kind", "nope"], dir), JournalError);
    assert.throws(() => runJournalCommand(["add", "--kind", "task"], dir), JournalError);
  } finally {
    done(dir);
  }
});
