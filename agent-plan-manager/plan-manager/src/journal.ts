// The work journal: the timestamped snippets Pedro sends during his day, plus the
// shift boundaries ("arrived at work" / "left work").
//
// It shares plans.sqlite with the plans but has its own append-only file,
// entries.jsonl, and its own line numbering — so a lost database is rebuilt from
// the file exactly the way the plan journal rebuilds the plans. An entry is not a
// plan and never creates one.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { dbFor } from "./plans.ts";
import { storeDir } from "./db.ts";

export const ENTRY_KINDS = ["in", "out", "note", "task", "reminder", "event", "plan"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export interface Entry {
  line: number;
  at: string;
  kind: EntryKind;
  text: string;
  session: string;
  actor: string;
  /** Opaque pointer to what the entry produced: gog-task:<id>, gcal:<id>, plan:<id>. */
  ref: string;
}

export class JournalError extends Error {}

/** His day is Lisbon's day, whatever the host clock is set to. */
const TZ = process.env.PI_JOURNAL_TZ?.trim() || "Europe/Lisbon";

function now(): string {
  return new Date().toISOString();
}

export function entriesPath(dir: string): string {
  return path.join(dir, "entries.jsonl");
}

/** `2026-12-07` — the date an ISO instant falls on in his timezone. */
export function day(iso: string, tz: string = TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(iso),
  );
}

export function clock(iso: string, tz: string = TZ): string {
  return new Intl.DateTimeFormat("pt-PT", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(
    new Date(iso),
  );
}

function caller(meta: { session?: string; actor?: string } = {}): { session: string; actor: string } {
  return {
    session: (meta.session ?? process.env.PI_SESSION_ID ?? `pid-${process.pid}`).trim(),
    actor: (meta.actor ?? process.env.PI_PLAN_ACTOR ?? "plan-manager").trim(),
  };
}

function fileLines(dir: string): number {
  const file = entriesPath(dir);
  if (!existsSync(file)) return 0;
  const text = readFileSync(file, "utf8");
  return text === "" ? 0 : text.split("\n").filter((line) => line.trim() !== "").length;
}

function rowToEntry(row: { line_no: number; at: string; kind: EntryKind; text: string; ref: string; session_id: string; actor: string }): Entry {
  return { line: row.line_no, at: row.at, kind: row.kind, text: row.text, session: row.session_id, actor: row.actor,
    ref: row.ref ?? "" };
}

/** Apply entries.jsonl lines the database has not seen yet. Idempotent. */
export function replayEntries(dir: string = storeDir()): number {
  const file = entriesPath(dir);
  if (!existsSync(file)) return 0;
  const db = dbFor(dir);
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const applied = (db.prepare("SELECT COALESCE(MAX(line_no), 0) AS n FROM entries").get() as { n: number }).n;
  let count = 0;
  for (let index = applied; index < lines.length; index += 1) {
    const event = JSON.parse(lines[index]) as {
      at: string;
      kind: EntryKind;
      text: string;
      ref?: string;
      session_id: string;
      actor: string;
    };
    db.prepare("INSERT OR REPLACE INTO entries (line_no, at, kind, text, ref, session_id, actor) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      index + 1,
      event.at,
      event.kind,
      event.text,
      event.ref ?? "",
      event.session_id,
      event.actor,
    );
    count += 1;
  }
  return count;
}

function insert(dir: string, kind: EntryKind, text: string, meta: { session?: string; actor?: string; ref?: string }): Entry {
  replayEntries(dir);
  const who = caller(meta);
  const at = now();
  const ref = (meta.ref ?? "").trim();
  const line = fileLines(dir) + 1;
  const record: Record<string, string> = { at, kind, text, session_id: who.session, actor: who.actor };
  if (ref) record.ref = ref;
  appendFileSync(entriesPath(dir), `${JSON.stringify(record)}\n`, "utf8");
  const db = dbFor(dir);
  db.prepare("INSERT OR REPLACE INTO entries (line_no, at, kind, text, ref, session_id, actor) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    line,
    at,
    kind,
    text,
    ref,
    who.session,
    who.actor,
  );
  return { line, at, kind, text, session: who.session, actor: who.actor, ref };
}

export function listEntries(options: { day?: string; since?: string; limit?: number; dir?: string } = {}): Entry[] {
  const dir = options.dir ?? storeDir();
  replayEntries(dir);
  const db = dbFor(dir);
  const rows = db.prepare("SELECT line_no, at, kind, text, ref, session_id, actor FROM entries ORDER BY at DESC, line_no DESC").all() as {
    line_no: number;
    at: string;
    kind: EntryKind;
    text: string;
    ref: string;
    session_id: string;
    actor: string;
  }[];
  let entries = rows.map(rowToEntry);
  if (options.day) entries = entries.filter((entry) => day(entry.at) === options.day);
  if (options.since) entries = entries.filter((entry) => entry.at.slice(0, 10) >= options.since!);
  entries.reverse();
  return options.limit ? entries.slice(-options.limit) : entries;
}

/** The shift still running, the last `in` with no `out` after it. */
export function openShift(dir: string = storeDir()): Entry | null {
  for (const entry of [...listEntries({ dir })].reverse()) {
    if (entry.kind === "out") return null;
    if (entry.kind === "in") return entry;
  }
  return null;
}

export function addEntry(
  kind: EntryKind,
  text = "",
  meta: { session?: string; actor?: string; ref?: string } = {},
  dir: string = storeDir(),
): string {
  if (kind !== "in" && kind !== "out" && text.trim() === "") {
    throw new JournalError("an entry needs some text: /journal add <text>");
  }
  const shift = openShift(dir);
  if (kind === "in" && shift) {
    throw new JournalError(`already clocked in at ${clock(shift.at)} (line ${shift.line}); /journal out first, or /journal add for a note`);
  }
  if (kind === "out" && !shift) throw new JournalError("no open shift to close: /journal in first");
  const entry = insert(dir, kind, text.trim(), meta);
  if (entry.kind === "in") return `Clocked in at ${clock(entry.at)} (${day(entry.at)})${entry.text ? ` — ${entry.text}` : ""}.`;
  if (entry.kind === "out") {
    const total = shift ? shiftMinutes(shift, entry) : 0;
    return `Clocked out at ${clock(entry.at)} — shift ${formatMinutes(total)} (in ${clock(shift!.at)}).`;
  }
  if (entry.kind === "note") return `Logged ${clock(entry.at)} — ${entry.text}`;
  const where = entry.ref ? ` · ${entry.ref}` : "";
  return `Logged ${entry.kind} at ${clock(entry.at)} — ${entry.text}${where}`;
}

const MARKS: Record<EntryKind, string> = {
  in: "→",
  out: "←",
  note: "•",
  task: "[task]",
  reminder: "[reminder]",
  event: "[event]",
  plan: "[plan]",
};

function lineOf(entry: Entry): string {
  const body = entry.text || (entry.kind === "in" ? "clocked in" : entry.kind === "out" ? "clocked out" : "");
  return `${MARKS[entry.kind]} ${body}${entry.ref ? ` (${entry.ref})` : ""}`;
}

export function shiftMinutes(start: Entry, end: Entry): number {
  return Math.max(0, Math.round((new Date(end.at).getTime() - new Date(start.at).getTime()) / 60000));
}

export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : `${h}h${String(m).padStart(2, "0")}`;
}

/** Every closed shift of a day, in order, plus the one still open. */
function shiftsOf(entries: Entry[]): { start: Entry; end: Entry | null }[] {
  const shifts: { start: Entry; end: Entry | null }[] = [];
  for (const entry of entries) {
    if (entry.kind === "in") shifts.push({ start: entry, end: null });
    else if (entry.kind === "out" && shifts.length > 0 && shifts[shifts.length - 1].end === null) {
      shifts[shifts.length - 1].end = entry;
    }
  }
  return shifts;
}

function describeShift(shift: { start: Entry; end: Entry | null }): string {
  const from = clock(shift.start.at);
  if (shift.end === null) return `${from} → open (started ${formatMinutes(Math.round((Date.now() - new Date(shift.start.at).getTime()) / 60000))} ago)`;
  return `${from} → ${clock(shift.end.at)} (${formatMinutes(shiftMinutes(shift.start, shift.end))})`;
}

export function formatToday(dir: string = storeDir()): string {
  const today = day(now());
  const entries = listEntries({ day: today, dir });
  if (entries.length === 0) return `Nothing journaled on ${today} yet.`;
  const shifts = shiftsOf(entries);
  const lines = [`Journal — ${today}`];
  if (shifts.length > 0) {
    const total = shifts.reduce((sum, shift) => sum + (shift.end ? shiftMinutes(shift.start, shift.end) : 0), 0);
    lines.push("", `Shift: ${shifts.map(describeShift).join(" · ")}${shifts.length > 1 ? "" : ""}`);
    lines.push(`Time at work: ${formatMinutes(total)}${shifts.some((s) => !s.end) ? " (current shift still open)" : ""}`);
  }
  lines.push("", "Entries:");
  for (const entry of entries) {
    lines.push(`- ${clock(entry.at)} ${lineOf(entry)}`);
  }
  return lines.join("\n");
}

export function formatEntries(options: { all?: boolean; since?: string; dir?: string } = {}): string {
  const dir = options.dir ?? storeDir();
  const entries = listEntries({ since: options.since, dir });
  const shown = options.all || options.since ? entries : entries.filter((entry) => day(entry.at) === day(now()));
  if (shown.length === 0) return "No journal entries.";
  const lines: string[] = [];
  let current = "";
  for (const entry of shown) {
    const date = day(entry.at);
    if (date !== current) {
      if (current !== "") lines.push("");
      lines.push(`${date}`);
      current = date;
    }
    lines.push(`- ${clock(entry.at)} ${lineOf(entry)}`);
  }
  return lines.join("\n");
}

/**
 * The small journal slice of the system prompt: is a shift running, and the last
 * few entries of today. Null when nothing was ever journaled.
 */
export function journalBlock(dir: string = storeDir(), limit = 4): string | null {
  let entries: Entry[];
  try {
    entries = listEntries({ dir });
  } catch {
    return null;
  }
  if (entries.length === 0) return null;
  const shift = openShift(dir);
  const today = entries.filter((entry) => day(entry.at) === day(now()));
  const lines: string[] = [];
  if (shift) {
    lines.push(`Shift open since ${clock(shift.at)} (${day(shift.at)}), ${formatMinutes(Math.round((Date.now() - new Date(shift.at).getTime()) / 60000))} ago.`);
  } else {
    const lastOut = [...entries].reverse().find((entry) => entry.kind === "out");
    lines.push(lastOut ? `No shift open (last out ${day(lastOut.at)} ${clock(lastOut.at)}).` : "No shift open.");
  }
  if (today.length > 0) {
    const recent = today.slice(-limit);
    lines.push(`Today (${day(now())}): ${recent.map((entry) => `${clock(entry.at)} ${entry.kind === "note" ? "" : `[${entry.kind}] `}${entry.text || entry.kind}`).join(" · ")}`);
  }
  return lines.join("\n");
}
