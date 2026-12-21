// The one verb table behind both entry points for the work journal: the /journal
// slash command and scripts/journal.ts. Same shape as plan-commands.ts: parse,
// return text, let the caller print it.
import {
  ENTRY_KINDS,
  type EntryKind,
  JournalError,
  addEntry,
  clock,
  day,
  formatEntries,
  formatToday,
  formatMinutes,
  listEntries,
  openShift,
} from "./journal.ts";
import { storeDir } from "./db.ts";
import type { Caller } from "./plans.ts";

export const JOURNAL_HELP = `Work journal — timestamped snippets and the shift clock. Deterministic, no model.

  /journal add <text>            log a snippet now ("started the truck", "lunch")
  /journal in [note]             clock in ("arrived at work"); refuses when already in
  /journal out [note]            clock out ("left work"); prints the shift length
  /journal open                  the shift still running, if any
  /journal today                 today's shift and entries
  /journal list [--all] [--since YYYY-MM-DD]   entries, today by default

  add also takes --kind note|task|reminder|event|plan (default note) and
  --ref <pointer> (gog-task:<id>, gcal:<id>, plan:<id>) so an entry can name what it
  produced. The diary is the base layer: note is a plain diary line, the other kinds
  are items the capture helper (agent/scripts/capture.ts) writes with their effect.

Times are Lisbon's; every entry is append-only in plans/entries.jsonl. An entry is
never a plan: /plan is untouched by journaling.`;

function words(list: string[]): string {
  return list.join(" ").trim();
}

/** Pull the options /journal add accepts out of the words; the rest is the text. */
function options(list: string[]): { rest: string[]; kind?: string; ref?: string } {
  const rest: string[] = [];
  let kind: string | undefined;
  let ref: string | undefined;
  for (let index = 0; index < list.length; index += 1) {
    const word = list[index];
    if (word === "--kind" || word === "--ref") {
      const value = list[index + 1];
      if (value === undefined) throw new JournalError(`${word} needs a value`);
      if (word === "--kind") kind = value;
      else ref = value;
      index += 1;
      continue;
    }
    rest.push(word);
  }
  return { rest, kind, ref };
}

function addWithOptions(rest: string[], meta: Caller, where: string): string {
  const parsed = options(rest);
  let kind: EntryKind = "note";
  if (parsed.kind !== undefined && parsed.kind !== "note") {
    if (!ENTRY_KINDS.includes(parsed.kind as EntryKind) || parsed.kind === "in" || parsed.kind === "out") {
      throw new JournalError(`--kind must be note, task, reminder, event or plan, got "${parsed.kind}"`);
    }
    kind = parsed.kind as EntryKind;
  }
  return addEntry(kind, words(parsed.rest), { ...meta, ref: parsed.ref }, where);
}

/** `/journal <verb> ...` as text. Throws JournalError for anything to fix. */
export function runJournalCommand(argv: string[], dir?: string, meta: Caller = {}): string {
  const where = dir ?? storeDir();
  const [verb = "", ...rest] = argv;
  if (verb === "" || verb === "help" || verb === "--help") return JOURNAL_HELP;

  if (verb === "add" || verb === "note" || verb === "log") return addWithOptions(rest, meta, where);
  if (verb === "in") return addEntry("in", words(rest), meta, where);
  if (verb === "out") return addEntry("out", words(rest), meta, where);

  if (verb === "open") {
    const shift = openShift(where);
    if (!shift) return "No shift open.";
    const ago = Math.round((Date.now() - new Date(shift.at).getTime()) / 60000);
    return `Shift open since ${clock(shift.at)} (${day(shift.at)}), ${formatMinutes(ago)} ago${shift.text ? ` — ${shift.text}` : ""}.`;
  }

  if (verb === "today") return formatToday(where);

  if (verb === "list" || verb === "entries") {
    const sinceAt = rest.indexOf("--since");
    const since = sinceAt === -1 ? undefined : rest[sinceAt + 1];
    if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
      throw new JournalError(`--since needs YYYY-MM-DD, got "${since}"`);
    }
    return formatEntries({ all: rest.includes("--all"), since, dir: where });
  }

  // Anything else is the common hands-free case: log the whole line as a snippet
  // rather than refuse it. Entries are append-only and visible in /journal today.
  return addWithOptions([verb, ...rest], meta, where);
}

/** Count for a status line; cheap because the store is local. */
export function todayCount(dir: string = storeDir()): number {
  return listEntries({ day: day(new Date().toISOString()), dir }).length;
}
