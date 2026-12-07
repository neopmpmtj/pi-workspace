// The one verb table behind both entry points for the work journal: the /journal
// slash command and scripts/journal.ts. Same shape as plan-commands.ts: parse,
// return text, let the caller print it.
import { JournalError, addEntry, clock, day, formatEntries, formatToday, formatMinutes, listEntries, openShift } from "./journal.ts";
import { storeDir } from "./db.ts";
import type { Caller } from "./plans.ts";

export const JOURNAL_HELP = `Work journal — timestamped snippets and the shift clock. Deterministic, no model.

  /journal add <text>            log a snippet now ("started the truck", "lunch")
  /journal in [note]             clock in ("arrived at work"); refuses when already in
  /journal out [note]            clock out ("left work"); prints the shift length
  /journal open                  the shift still running, if any
  /journal today                 today's shift and entries
  /journal list [--all] [--since YYYY-MM-DD]   entries, today by default

Times are Lisbon's; every entry is append-only in plans/entries.jsonl. An entry is
never a plan: /plan is untouched by journaling.`;

function words(list: string[]): string {
  return list.join(" ").trim();
}

/** `/journal <verb> ...` as text. Throws JournalError for anything to fix. */
export function runJournalCommand(argv: string[], dir?: string, meta: Caller = {}): string {
  const where = dir ?? storeDir();
  const [verb = "", ...rest] = argv;
  if (verb === "" || verb === "help" || verb === "--help") return JOURNAL_HELP;

  if (verb === "add" || verb === "note" || verb === "log") return addEntry("note", words(rest), meta, where);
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
  return addEntry("note", words([verb, ...rest]), meta, where);
}

/** Count for a status line; cheap because the store is local. */
export function todayCount(dir: string = storeDir()): number {
  return listEntries({ day: day(new Date().toISOString()), dir }).length;
}
