#!/usr/bin/env node
/**
 * capture.ts — the one deterministic intake for written requests.
 *
 * Every written request lands in the diary first (plan-manager's journal, kind +
 * ref) and, when it carries one, in its destination:
 *
 *   note      → journal only
 *   task      → journal + one Google Task on the Reminders list (optional due date)
 *   reminder  → journal + Google Task + a 15-minute Google Calendar event
 *   event     → journal + Google Calendar event (free/busy checked)
 *
 * The JEV nodes call the journal mirror themselves; this helper is the model-side
 * path for messages that did not match a node, and the one place a caller needs
 * to know. No model runs here and the output is one line per leg.
 *
 *   node --experimental-strip-types capture.ts note "text" [--ref R] [--dry-run]
 *   ... capture.ts task "title" [--due today|tomorrow|YYYY-MM-DD] [--notes T] [--dry-run]
 *   ... capture.ts reminder "title" --at YYYY-MM-DDTHH:MM [--dry-run]
 *   ... capture.ts event "title" --start YYYY-MM-DDTHH:MM [--end ...] [--location ...]
 *                               [--description ...] [--dry-run]
 *
 * Times are Europe/Lisbon. `--dry-run` prints the legs and writes nothing.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addEntry, type EntryKind } from "../../agent-plan-manager/plan-manager/src/journal.ts";

const ZONE = "Europe/Lisbon";
const TASKS_LIST_TITLE = "Reminders";
const SUMMARY_PREFIX = "Reminder: ";
const EVENT_MINUTES = 60;
const REMINDER_MINUTES = 15;
const GOG_ENV_FILE = path.join(os.homedir(), ".pi/agent-gog-workspace-agents/sm-google-workspace/.env");

export class CaptureError extends Error {}

export interface Args {
  verb: string;
  text: string;
  flags: Record<string, string | boolean>;
}

export interface Outcome {
  ok: boolean;
  lines: string[];
  data?: Record<string, unknown>;
}

const VALUE_FLAGS = new Set(["due", "notes", "at", "start", "end", "location", "description", "ref", "kind"]);

export function parseArgv(argv: string[]): Args {
  const words: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (VALUE_FLAGS.has(name)) {
        const value = eq === -1 ? argv[(index += 1)] : arg.slice(eq + 1);
        if (value === undefined) throw new CaptureError(`--${name} needs a value`);
        flags[name] = value;
      } else {
        flags[name] = eq === -1 ? true : arg.slice(eq + 1);
      }
    } else {
      words.push(arg);
    }
  }
  const [verb = "", ...rest] = words;
  return { verb, text: rest.join(" ").trim(), flags };
}

function flag(args: Args, name: string): string | undefined {
  const value = args.flags[name];
  return typeof value === "string" ? value : undefined;
}

// ------------------------------------------------------------------ time

function zoneParts(ms: number): Record<string, number> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return parts;
}

/** Milliseconds east of UTC at that instant (0 in winter, +3600000 in summer). */
function offsetEast(ms: number): number {
  const p = zoneParts(ms);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(ms / 1000) * 1000;
}

/** Local wall time "YYYY-MM-DDTHH:MM" in Europe/Lisbon → the instant it names. */
export function lisbonDate(local: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(local.trim());
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const guess = wall - offsetEast(wall);
  const date = new Date(wall - offsetEast(guess));
  if (Number.isNaN(date.getTime())) return null;
  // Reject a wall time that does not exist (DST jump); the round-trip will differ.
  const check = zoneParts(date.getTime());
  if (check.year !== year || check.month !== month || check.day !== day || check.hour !== hour || check.minute !== minute) return null;
  return date;
}

export function dayInZone(date: Date): string {
  const p = zoneParts(date.getTime());
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function clockInZone(date: Date): string {
  const p = zoneParts(date.getTime());
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function formatLocal(date: Date): string {
  const p = zoneParts(date.getTime());
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const weekday = days[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${weekday} ${String(p.day).padStart(2, "0")} ${months[p.month - 1]} ${String(p.year)} ${clockInZone(date)}`;
}

/** An ISO string with the local offset, as the calendar node sends it. */
export function isoLocal(date: Date): string {
  const off = offsetEast(date.getTime());
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off) / 60000;
  const local = new Date(date.getTime() + off).toISOString().slice(0, 19);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function addDays(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + days));
  return next.toISOString().slice(0, 10);
}

export function resolveDue(value: string): string {
  const raw = value.trim().toLowerCase();
  if (raw === "today") return dayInZone(new Date());
  if (raw === "tomorrow") return addDays(dayInZone(new Date()), 1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [year, month, day] = raw.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.toISOString().slice(0, 10) === raw) return raw;
  }
  throw new CaptureError(`--due must be today, tomorrow or YYYY-MM-DD, got "${value}"`);
}

// ------------------------------------------------------------------ gog

function loadEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

function gogBin(): string {
  if (process.env.GOG_BIN) return process.env.GOG_BIN;
  const local = path.join(os.homedir(), ".pi", "agent", "bin", "gog");
  return existsSync(local) ? local : "gog";
}

interface GogResult {
  code: number;
  stdout: string;
  stderr: string;
  json: unknown;
}

function gog(args: string[]): GogResult {
  const env = { ...process.env, ...loadEnvFile(GOG_ENV_FILE) };
  const proc = spawnSync(gogBin(), args, { env, encoding: "utf8", timeout: 60_000 });
  const stdout = proc.stdout ?? "";
  const stderr = proc.stderr ?? "";
  let json: unknown = null;
  try {
    json = JSON.parse(stdout.trim() || "null");
  } catch {
    json = null;
  }
  return { code: proc.status ?? 1, stdout, stderr, json };
}

function gogFailure(label: string, result: GogResult): string {
  return `${label}: ${(result.stderr || result.stdout || `exit ${result.code}`).trim().slice(-300)}`;
}

function items(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter((item): item is Record<string, unknown> => !!item && typeof item === "object");
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  for (const key of ["tasklists", "items", "tasks", "lists", "events"]) {
    const value = record[key];
    if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object");
  }
  if (record.id) return [record];
  return [];
}

function tasksListId(): string {
  const listed = gog(["tasks", "lists", "-j", "--no-input"]);
  if (listed.code !== 0) throw new CaptureError(gogFailure("gog tasks lists failed", listed));
  for (const item of items(listed.json)) {
    const title = String(item.title ?? "").trim();
    if (title.toLowerCase() === TASKS_LIST_TITLE.toLowerCase() && item.id) return String(item.id);
  }
  const created = gog(["tasks", "lists", "create", "--title", TASKS_LIST_TITLE, "-j", "--no-input"]);
  const id = created.code === 0 ? (created.json as Record<string, unknown> | null)?.id ?? null : null;
  if (!id) throw new CaptureError(gogFailure(`gog tasks lists create failed`, created));
  return String(id);
}

function openTasks(listId: string): { id: string; title: string }[] {
  const listed = gog(["tasks", "list", listId, "-j", "--no-input"]);
  if (listed.code !== 0) throw new CaptureError(gogFailure("gog tasks list failed", listed));
  const rows: { id: string; title: string }[] = [];
  for (const item of items(listed.json)) {
    if (String(item.status ?? "").toLowerCase() === "completed") continue;
    if (!item.id || !item.title) continue;
    rows.push({ id: String(item.id), title: String(item.title) });
  }
  return rows;
}

function addTask(listId: string, title: string, due: string | undefined, notes: string | undefined): string {
  const args = ["tasks", "add", listId, "-j", "--no-input", "--title", title];
  if (due) args.push("--due", due);
  if (notes) args.push("--notes", notes);
  const result = gog(args);
  if (result.code !== 0) throw new CaptureError(gogFailure("gog tasks add failed", result));
  const payload = result.json as Record<string, unknown> | null;
  const task = (payload?.task ?? payload) as Record<string, unknown> | null;
  const id = task?.id;
  if (!id) throw new CaptureError("gog tasks add printed no id");
  return String(id);
}

interface EventInput {
  summary: string;
  start: Date;
  end: Date;
  location?: string;
  description?: string;
  freebusy: boolean;
}

interface CreatedEvent {
  status: "created" | "skipped";
  id: string;
  link?: string;
}

function eventsInWindow(start: Date, end: Date): Record<string, unknown>[] {
  const listed = gog(["calendar", "events", "primary", "-j", "--from", isoLocal(start), "--to", isoLocal(end)]);
  if (listed.code !== 0) return [];
  return items(listed.json);
}

function ensureFree(start: Date, end: Date): void {
  const result = gog(["calendar", "freebusy", "primary", "-j", "--from", isoLocal(start), "--to", isoLocal(end)]);
  if (result.code !== 0) throw new CaptureError(gogFailure("gog calendar freebusy failed", result));
  const calendars = (result.json as Record<string, unknown> | null)?.calendars as Record<string, unknown> | undefined;
  const primary = calendars?.primary as Record<string, unknown> | undefined;
  if (!primary || typeof primary !== "object") throw new CaptureError("freebusy returned no primary calendar - refusing to write blind");
  const busy = primary.busy ?? [];
  if (!Array.isArray(busy)) throw new CaptureError("freebusy returned a malformed busy list - refusing to write blind");
  if (busy.length > 0) {
    const first = (busy[0] ?? {}) as Record<string, unknown>;
    throw new CaptureError(`slot is BUSY (${first.start ?? "?"} → ${first.end ?? "?"})`);
  }
}

function createCalendarEvent(input: EventInput): CreatedEvent {
  if (input.freebusy) ensureFree(input.start, input.end);
  const wanted = input.summary.trim().toLowerCase();
  const existing = eventsInWindow(input.start, input.end).find(
    (event) => String(event.summary ?? "").trim().toLowerCase() === wanted,
  );
  if (existing?.id) {
    return { status: "skipped", id: String(existing.id), link: typeof existing.htmlLink === "string" ? existing.htmlLink : undefined };
  }
  const args = [
    "calendar", "create", "primary", "-j",
    "--summary", input.summary,
    "--from", isoLocal(input.start),
    "--to", isoLocal(input.end),
    "--timezone", ZONE,
  ];
  if (input.location) args.push("--location", input.location);
  if (input.description) args.push("--description", input.description);
  const result = gog(args);
  if (result.code !== 0) throw new CaptureError(gogFailure("gog calendar create failed", result));
  const payload = result.json as Record<string, unknown> | null;
  const event = ((payload?.event ?? payload) ?? {}) as Record<string, unknown>;
  const id = event.id ? String(event.id) : "";
  if (!id) throw new CaptureError("gog calendar create printed no id");
  return { status: "created", id, link: typeof event.htmlLink === "string" ? event.htmlLink : undefined };
}

// ------------------------------------------------------------------ commands

function actor(): string {
  return process.env.PI_PLAN_ACTOR?.trim() || "cos";
}

function requireText(args: Args, what: string): string {
  if (!args.text) throw new CaptureError(`${what} needs a text`);
  return args.text;
}

function journalFailure(kind: EntryKind, text: string, why: string): never {
  try {
    addEntry("note", `${text} — NOT created (${kind}): ${why}`, { actor: actor() });
  } catch {
    // The chat reply still carries the failure.
  }
  throw new CaptureError(`${kind} not created: ${why}`);
}

export function captureNote(args: Args, dry: boolean): Outcome {
  const text = requireText(args, "note");
  const ref = flag(args, "ref");
  if (dry) return { ok: true, lines: [`[dry-run] journal note: ${text}${ref ? ` (${ref})` : ""}`] };
  const line = addEntry("note", text, { actor: actor(), ref });
  return { ok: true, lines: [line] };
}

export function captureTask(args: Args, dry: boolean): Outcome {
  const title = requireText(args, "task");
  const dueFlag = flag(args, "due");
  const due = dueFlag ? resolveDue(dueFlag) : undefined;
  const notes = flag(args, "notes");
  if (dry) {
    const legs = [`journal task: ${title}`];
    legs.push(`Google Tasks [${TASKS_LIST_TITLE}]: "${title}"${due ? ` due ${due}` : ""}${notes ? ` notes "${notes}"` : ""}`);
    return { ok: true, lines: [`[dry-run] ${legs.join(" → ")}`] };
  }
  let listId: string;
  try {
    listId = tasksListId();
  } catch (error) {
    journalFailure("task", title, (error as Error).message);
  }
  const existing = openTasks(listId).find((task) => task.title.trim().toLowerCase() === title.trim().toLowerCase());
  if (existing) {
    const line = addEntry("task", title, { actor: actor(), ref: `gog-task:${existing.id}` });
    return {
      ok: true,
      lines: [`already on Google Tasks [${TASKS_LIST_TITLE}] (${existing.id}) — nothing new added`, line],
      data: { kind: "task", ref: `gog-task:${existing.id}`, task_id: existing.id, existing: true },
    };
  }
  let taskId: string;
  try {
    taskId = addTask(listId, title, due, notes);
  } catch (error) {
    journalFailure("task", title, (error as Error).message);
  }
  const line = addEntry("task", title, { actor: actor(), ref: `gog-task:${taskId}` });
  return {
    ok: true,
    lines: [`Google Tasks [${TASKS_LIST_TITLE}]: ${title}${due ? ` · due ${due}` : ""} (${taskId})`, line],
    data: { kind: "task", ref: `gog-task:${taskId}`, task_id: taskId, due },
  };
}

export function captureReminder(args: Args, dry: boolean): Outcome {
  const title = requireText(args, "reminder");
  const atRaw = flag(args, "at");
  if (!atRaw) throw new CaptureError("reminder needs --at YYYY-MM-DDTHH:MM");
  const start = lisbonDate(atRaw);
  if (!start) throw new CaptureError(`--at must be YYYY-MM-DDTHH:MM (Europe/Lisbon), got "${atRaw}"`);
  const end = new Date(start.getTime() + REMINDER_MINUTES * 60_000);
  const due = dayInZone(start);
  const notes = `due ${clockInZone(start)} ${ZONE}`;
  const summary = SUMMARY_PREFIX + title;
  if (dry) {
    return {
      ok: true,
      lines: [
        `[dry-run] journal reminder: ${title} → Google Tasks [${TASKS_LIST_TITLE}] due ${due} (${notes}) → ` +
          `Google Calendar "${summary}" ${formatLocal(start)} → ${clockInZone(end)}`,
      ],
    };
  }
  let listId: string;
  try {
    listId = tasksListId();
  } catch (error) {
    journalFailure("reminder", title, (error as Error).message);
  }
  const existing = openTasks(listId).find((task) => task.title.trim().toLowerCase() === title.trim().toLowerCase());
  let taskId: string;
  if (existing) {
    taskId = existing.id;
  } else {
    try {
      taskId = addTask(listId, title, due, notes);
    } catch (error) {
      journalFailure("reminder", title, (error as Error).message);
    }
  }
  let eventId: string | undefined;
  let eventLine: string;
  try {
    const event = createCalendarEvent({ summary, start, end, freebusy: false });
    eventId = event.id;
    eventLine = event.status === "skipped"
      ? `Google Calendar: "${summary}" already there (${event.id})`
      : `Google Calendar: "${summary}" ${formatLocal(start)} → ${clockInZone(end)} (${event.id})`;
  } catch (error) {
    eventLine = `Google Calendar event NOT created: ${(error as Error).message}`;
  }
  const refs = [`gog-task:${taskId}`];
  if (eventId) refs.push(`gcal:${eventId}`);
  const line = addEntry("reminder", title, { actor: actor(), ref: refs.join(" ") });
  const lines = [`Google Tasks [${TASKS_LIST_TITLE}]: ${title} · ${notes} (${taskId})`, eventLine, line];
  return {
    ok: Boolean(eventId),
    lines,
    data: { kind: "reminder", ref: refs.join(" "), task_id: taskId, event_id: eventId },
  };
}

export function captureEvent(args: Args, dry: boolean): Outcome {
  const title = requireText(args, "event");
  const startRaw = flag(args, "start");
  if (!startRaw) throw new CaptureError("event needs --start YYYY-MM-DDTHH:MM");
  const start = lisbonDate(startRaw);
  if (!start) throw new CaptureError(`--start must be YYYY-MM-DDTHH:MM (Europe/Lisbon), got "${startRaw}"`);
  const endRaw = flag(args, "end");
  const end = endRaw ? lisbonDate(endRaw) : new Date(start.getTime() + EVENT_MINUTES * 60_000);
  if (!end) throw new CaptureError(`--end must be YYYY-MM-DDTHH:MM (Europe/Lisbon), got "${endRaw}"`);
  if (end.getTime() <= start.getTime()) throw new CaptureError("--end must be after --start");
  const location = flag(args, "location");
  const description = flag(args, "description");
  if (dry) {
    return {
      ok: true,
      lines: [
        `[dry-run] journal event: ${title} → free/busy check → Google Calendar "${title}" ` +
          `${formatLocal(start)} → ${clockInZone(end)}${location ? ` · ${location}` : ""}`,
      ],
    };
  }
  let created: CreatedEvent;
  try {
    created = createCalendarEvent({ summary: title, start, end, location, description, freebusy: true });
  } catch (error) {
    journalFailure("event", title, (error as Error).message);
  }
  if (created.status === "skipped") {
    return { ok: true, lines: [`already on the calendar (${created.id}) — nothing new written`], data: { skipped: true, event_id: created.id } };
  }
  const line = addEntry("event", title, { actor: actor(), ref: `gcal:${created.id}` });
  return {
    ok: true,
    lines: [
      `Google Calendar: ${title} · ${formatLocal(start)} → ${clockInZone(end)}${location ? ` · ${location}` : ""} (${created.id})`,
      line,
    ],
    data: { kind: "event", ref: `gcal:${created.id}`, event_id: created.id, link: created.link },
  };
}

const USAGE = `capture.ts — journal first, then the destination (Europe/Lisbon times)

  capture.ts note "text" [--ref R] [--dry-run]
  capture.ts task "title" [--due today|tomorrow|YYYY-MM-DD] [--notes T] [--dry-run]
  capture.ts reminder "title" --at YYYY-MM-DDTHH:MM [--dry-run]
  capture.ts event "title" --start YYYY-MM-DDTHH:MM [--end YYYY-MM-DDTHH:MM]
                              [--location L] [--description D] [--dry-run]

  --json prints one JSON object instead of the human lines.`;

export function run(argv: string[]): { code: number; output: string } {
  let args: Args;
  try {
    args = parseArgv(argv);
  } catch (error) {
    return { code: 1, output: `[FAIL] ${(error as Error).message}` };
  }
  if (args.flags.help || !args.verb) return { code: args.verb ? 0 : 2, output: USAGE };
  const dry = args.flags["dry-run"] === true;
  let outcome: Outcome;
  try {
    if (args.verb === "note") outcome = captureNote(args, dry);
    else if (args.verb === "task") outcome = captureTask(args, dry);
    else if (args.verb === "reminder") outcome = captureReminder(args, dry);
    else if (args.verb === "event") outcome = captureEvent(args, dry);
    else throw new CaptureError(`unknown verb "${args.verb}" (note, task, reminder, event)`);
  } catch (error) {
    if (error instanceof CaptureError) return { code: 1, output: `[FAIL] ${error.message}` };
    return { code: 1, output: `[FAIL] ${(error as Error).message}` };
  }
  if (args.flags.json === true) {
    return { code: outcome.ok ? 0 : 1, output: JSON.stringify({ ok: outcome.ok, verb: args.verb, ...outcome.data, lines: outcome.lines }, null, 2) };
  }
  return { code: outcome.ok ? 0 : 1, output: outcome.lines.join("\n") };
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invoked && invoked === fileURLToPath(import.meta.url)) {
  const { code, output } = run(process.argv.slice(2));
  if (code === 0) process.stdout.write(`${output}\n`);
  else process.stderr.write(`${output}\n`);
  process.exitCode = code;
}
