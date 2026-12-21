import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseArgv, lisbonDate, isoLocal, resolveDue, run } from "../scripts/capture.ts";

describe("capture argument parsing", () => {
  it("keeps the words as the text and lifts the flags out", () => {
    const args = parseArgv(["task", "call", "the", "plumber", "--due", "tomorrow", "--dry-run"]);
    assert.equal(args.verb, "task");
    assert.equal(args.text, "call the plumber");
    assert.equal(args.flags.due, "tomorrow");
    assert.equal(args.flags["dry-run"], true);
  });

  it("refuses a flag that needs a value and has none", () => {
    assert.throws(() => parseArgv(["reminder", "pills", "--at"]));
  });
});

describe("capture time handling", () => {
  it("maps Lisbon winter and summer wall times to the right instant", () => {
    assert.equal(lisbonDate("2027-01-03T09:00")?.toISOString(), "2027-01-03T09:00:00.000Z");
    assert.equal(lisbonDate("2027-07-03T09:00")?.toISOString(), "2027-07-03T08:00:00.000Z");
    assert.equal(isoLocal(lisbonDate("2027-07-03T09:00")!), "2027-07-03T09:00:00+01:00");
    assert.equal(isoLocal(lisbonDate("2027-01-03T09:00")!), "2027-01-03T09:00:00+00:00");
  });

  it("refuses a malformed or impossible wall time", () => {
    assert.equal(lisbonDate("tomorrow morning"), null);
    assert.equal(lisbonDate("2027-13-40T09:00"), null);
    assert.equal(lisbonDate("2027-03-28T01:30"), null); // DST jump in Lisbon
  });

  it("resolves due dates relative to today and rejects junk", () => {
    const today = new Date();
    assert.match(resolveDue("today"), /^\d{4}-\d{2}-\d{2}$/);
    const t = resolveDue("today");
    const tomorrow = resolveDue("tomorrow");
    assert.ok(tomorrow > t);
    assert.equal(resolveDue("2027-01-03"), "2027-01-03");
    assert.throws(() => resolveDue("someday"));
    assert.throws(() => resolveDue("2027-02-30"));
  });
});

describe("capture dry runs write nothing", () => {
  it("prints both legs for a task", () => {
    const { code, output } = run(["task", "call the plumber", "--due", "2027-01-03", "--dry-run"]);
    assert.equal(code, 0);
    assert.match(output, /journal task: call the plumber/);
    assert.match(output, /Google Tasks \[Reminders\]: "call the plumber" due 2027-01-03/);
  });

  it("prints the task and the event for a reminder", () => {
    const { code, output } = run(["reminder", "take the pills", "--at", "2027-01-03T09:00", "--dry-run"]);
    assert.equal(code, 0);
    assert.match(output, /Google Tasks \[Reminders\] due 2027-01-03/);
    assert.match(output, /Google Calendar "Reminder: take the pills"/);
  });

  it("prints the free/busy check and the event", () => {
    const { code, output } = run(["event", "Dentist", "--start", "2027-01-03T10:00", "--dry-run"]);
    assert.equal(code, 0);
    assert.match(output, /free\/busy check/);
    assert.match(output, /Google Calendar "Dentist"/);
  });

  it("refuses an unknown verb and a missing required time", () => {
    assert.equal(run(["nope", "x"]).code, 1);
    assert.match(run(["reminder", "x"]).output, /needs --at/);
    assert.match(run(["event", "x"]).output, /needs --start/);
  });
});
