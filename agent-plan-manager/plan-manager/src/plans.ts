// The plan store: SQLite is the working truth, journal.jsonl is the durable record.
//
// Every mutation is one journal event. The same `applyEvent` runs when the file
// is replayed, so a lost plans.sqlite is rebuilt from the journal line by line.
// No entry point writes SQL of its own: /plan and scripts/plan.ts both call here.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openPlanDb, storeDir } from "./db.ts";

export type PlanStatus = "active" | "paused" | "closed";
export type StepState = "todo" | "doing" | "done";

export interface Step {
  ordinal: number;
  text: string;
  state: StepState;
  created: string;
  updated: string;
}

export interface Note {
  at: string;
  text: string;
}

export interface Plan {
  id: string;
  title: string;
  goal: string;
  status: PlanStatus;
  created: string;
  updated: string;
  closed: string | null;
  steps: Step[];
  notes: Note[];
}

export interface PlanStats {
  id: string;
  title: string;
  status: PlanStatus;
  created: string;
  updated: string;
  daysOpen: number;
  writes: number;
  sessions: number;
  done: number;
  total: number;
}

export interface Caller {
  /** Session that issued the write; new session, new row in `sessions` stats. */
  session?: string;
  /** `cos`, `plan-manager`, `cli` — whoever ran the verb. */
  actor?: string;
}

export class PlanError extends Error {}

interface PlanEvent {
  at: string;
  plan_id: string;
  session_id: string;
  actor: string;
  verb: string;
  detail: string;
}

const DBS = new Map<string, DatabaseSync>();

function now(): string {
  return new Date().toISOString();
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

export function dbFor(dir: string): DatabaseSync {
  const cached = DBS.get(dir);
  if (cached) return cached;
  const db = openPlanDb(dir);
  DBS.set(dir, db);
  return db;
}

/** Tests open many stores; close them so WAL files do not pile up. */
export function closeStore(dir: string): void {
  const db = DBS.get(dir);
  if (!db) return;
  db.close();
  DBS.delete(dir);
}

export function journalPath(dir: string): string {
  return path.join(dir, "journal.jsonl");
}

function caller(meta: Caller = {}): { session: string; actor: string } {
  return {
    session: (meta.session ?? process.env.PI_SESSION_ID ?? `pid-${process.pid}`).trim(),
    actor: (meta.actor ?? process.env.PI_PLAN_ACTOR ?? "plan-manager").trim(),
  };
}

function journalLines(dir: string): number {
  const file = journalPath(dir);
  if (!existsSync(file)) return 0;
  const text = readFileSync(file, "utf8");
  return text === "" ? 0 : text.split("\n").filter((line) => line.trim() !== "").length;
}

/** One event → database rows. Used live and during replay; never appends to the journal. */
function applyEvent(db: DatabaseSync, event: PlanEvent, lineNo: number): void {
  const detail = event.detail === "" ? {} : (JSON.parse(event.detail) as Record<string, unknown>);
  const text = (key: string): string => (typeof detail[key] === "string" ? (detail[key] as string) : "");
  const num = (key: string): number => (typeof detail[key] === "number" ? (detail[key] as number) : 0);

  if (event.verb === "new") {
    db.prepare(
      "INSERT INTO plans (id, title, goal, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
    ).run(event.plan_id, text("title"), text("goal"), event.at, event.at);
  } else if (event.verb === "append") {
    const row = db.prepare("SELECT COALESCE(MAX(ordinal), 0) AS n FROM steps WHERE plan_id = ?").get(event.plan_id) as {
      n: number;
    };
    db.prepare("INSERT INTO steps (plan_id, ordinal, text, state, created_at, updated_at) VALUES (?, ?, ?, 'todo', ?, ?)").run(
      event.plan_id,
      row.n + 1,
      text("text"),
      event.at,
      event.at,
    );
    db.prepare("UPDATE plans SET updated_at = ? WHERE id = ?").run(event.at, event.plan_id);
  } else if (event.verb === "state") {
    db.prepare("UPDATE steps SET state = ?, updated_at = ? WHERE plan_id = ? AND ordinal = ?").run(
      text("state"),
      event.at,
      event.plan_id,
      num("ordinal"),
    );
    db.prepare("UPDATE plans SET updated_at = ? WHERE id = ?").run(event.at, event.plan_id);
  } else if (event.verb === "note") {
    db.prepare("INSERT INTO notes (plan_id, at, text) VALUES (?, ?, ?)").run(event.plan_id, event.at, text("text"));
    db.prepare("UPDATE plans SET updated_at = ? WHERE id = ?").run(event.at, event.plan_id);
  } else if (event.verb === "pause") {
    db.prepare("UPDATE plans SET status = 'paused', updated_at = ? WHERE id = ?").run(event.at, event.plan_id);
  } else if (event.verb === "resume") {
    db.prepare("UPDATE plans SET status = 'active', updated_at = ? WHERE id = ?").run(event.at, event.plan_id);
  } else if (event.verb === "close") {
    db.prepare("UPDATE plans SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(
      event.at,
      event.at,
      event.plan_id,
    );
    if (text("summary") !== "") {
      db.prepare("INSERT INTO notes (plan_id, at, text) VALUES (?, ?, ?)").run(event.plan_id, event.at, text("summary"));
    }
  } else {
    throw new PlanError(`unknown journal verb "${event.verb}"`);
  }

  db.prepare(
    "INSERT INTO interactions (plan_id, session_id, actor, verb, detail, at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(event.plan_id, event.session_id, event.actor, event.verb, event.detail, event.at);
  db.prepare("INSERT OR REPLACE INTO journal (line_no, at, plan_id, session_id, actor, verb, detail) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    lineNo,
    event.at,
    event.plan_id,
    event.session_id,
    event.actor,
    event.verb,
    event.detail,
  );
}

/** Replay journal lines the database has not applied yet. Returns how many were applied. */
export function replayJournal(dir: string = storeDir()): number {
  const file = journalPath(dir);
  if (!existsSync(file)) return 0;
  const db = dbFor(dir);
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const applied = (db.prepare("SELECT COALESCE(MAX(line_no), 0) AS n FROM journal").get() as { n: number }).n;
  let count = 0;
  for (let index = applied; index < lines.length; index += 1) {
    const event = JSON.parse(lines[index]) as PlanEvent;
    db.exec("BEGIN");
    try {
      applyEvent(db, event, index + 1);
      db.exec("COMMIT");
      count += 1;
    } catch (error) {
      db.exec("ROLLBACK");
      throw new PlanError(`journal line ${index + 1} is unreadable (${(error as Error).message})`);
    }
  }
  return count;
}

function readPlan(db: DatabaseSync, id: string): Plan {
  const row = db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as
    | { id: string; title: string; goal: string; status: PlanStatus; created_at: string; updated_at: string; closed_at: string | null }
    | undefined;
  if (!row) throw new PlanError(`no plan "${id}"`);
  const steps = db.prepare("SELECT ordinal, text, state, created_at, updated_at FROM steps WHERE plan_id = ? ORDER BY ordinal").all(id) as {
    ordinal: number;
    text: string;
    state: StepState;
    created_at: string;
    updated_at: string;
  }[];
  const notes = db.prepare("SELECT at, text FROM notes WHERE plan_id = ? ORDER BY at, id").all(id) as { at: string; text: string }[];
  return {
    id: row.id,
    title: row.title,
    goal: row.goal,
    status: row.status,
    created: row.created_at,
    updated: row.updated_at,
    closed: row.closed_at,
    steps: steps.map((s) => ({ ordinal: s.ordinal, text: s.text, state: s.state, created: s.created_at, updated: s.updated_at })),
    notes,
  };
}

/** Persist one event, then rewrite that plan's rendered view. */
function commit(dir: string, event: PlanEvent): Plan {
  const db = dbFor(dir);
  const lineNo = journalLines(dir) + 1;
  appendFileSync(journalPath(dir), `${JSON.stringify(event)}\n`, "utf8");
  db.exec("BEGIN");
  try {
    applyEvent(db, event, lineNo);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error instanceof PlanError ? error : new PlanError((error as Error).message);
  }
  return writeView(dir, readPlan(db, event.plan_id));
}

function writeView(dir: string, plan: Plan): Plan {
  const folder = path.join(dir, plan.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "PLAN.md"), `${renderPlan(plan)}\n`, "utf8");
  return plan;
}

export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "plan" : slug;
}

export function planIds(dir: string = storeDir()): string[] {
  const db = dbFor(dir);
  return (db.prepare("SELECT id FROM plans ORDER BY updated_at DESC").all() as { id: string }[]).map((row) => row.id);
}

/** Exact id, else a unique prefix. Ambiguity and misses are errors, never guesses. */
export function resolvePlan(dir: string, token: string): Plan {
  const wanted = token.trim();
  if (wanted === "") throw new PlanError("which plan? give an id (see /plan list)");
  const db = dbFor(dir);
  if (db.prepare("SELECT 1 FROM plans WHERE id = ?").get(wanted)) return readPlan(db, wanted);
  const matches = planIds(dir).filter((id) => id.startsWith(wanted));
  if (matches.length === 1) return readPlan(db, matches[0]);
  if (matches.length === 0) throw new PlanError(`no plan matches "${wanted}"`);
  throw new PlanError(`"${wanted}" is ambiguous: ${matches.join(", ")}`);
}

export function createPlan(title: string, options: { goal?: string; dir?: string; caller?: Caller } = {}): Plan {
  const clean = title.trim();
  if (clean === "") throw new PlanError("a plan needs a title");
  const dir = options.dir ?? storeDir();
  replayJournal(dir);
  const base = slugify(clean);
  const taken = new Set(planIds(dir));
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  const who = caller(options.caller);
  return commit(dir, {
    at: now(),
    plan_id: id,
    session_id: who.session,
    actor: who.actor,
    verb: "new",
    detail: JSON.stringify({ title: clean, goal: (options.goal ?? "").trim() }),
  });
}

export function listPlans(options: { all?: boolean; dir?: string } = {}): Plan[] {
  const dir = options.dir ?? storeDir();
  const db = dbFor(dir);
  const rows = db
    .prepare("SELECT id FROM plans WHERE ? = 1 OR status <> 'closed' ORDER BY updated_at DESC")
    .all(options.all === true ? 1 : 0) as { id: string }[];
  return rows.map((row) => readPlan(db, row.id));
}

export function getPlan(token: string, dir: string = storeDir()): Plan {
  return resolvePlan(dir, token);
}

export function appendStep(token: string, text: string, dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  const clean = text.trim();
  if (clean === "") throw new PlanError("what should be appended? give the step text");
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; resume it or open a new one`);
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "append",
    detail: JSON.stringify({ text: clean }),
  });
}

export function setStepState(token: string, ordinal: number, state: StepState, dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  const step = plan.steps.find((s) => s.ordinal === ordinal);
  if (!step) throw new PlanError(`plan "${plan.id}" has no step ${ordinal}`);
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "state",
    detail: JSON.stringify({ ordinal, state }),
  });
}

export function addNote(token: string, text: string, dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  const clean = text.trim();
  if (clean === "") throw new PlanError("what is the note? give its text");
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "note",
    detail: JSON.stringify({ text: clean }),
  });
}

export function pausePlan(token: string, reason = "", dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; resume it first`);
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "pause",
    detail: JSON.stringify({ reason: reason.trim() }),
  });
}

export function resumePlan(token: string, note = "", dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; open a new plan instead`);
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "resume",
    detail: JSON.stringify({ note: note.trim() }),
  });
}

export function closePlan(token: string, summary = "", dir: string = storeDir(), meta: Caller = {}): Plan {
  const plan = resolvePlan(dir, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is already closed`);
  const who = caller(meta);
  return commit(dir, {
    at: now(),
    plan_id: plan.id,
    session_id: who.session,
    actor: who.actor,
    verb: "close",
    detail: JSON.stringify({ summary: summary.trim() }),
  });
}

/** Days since the plan started, frozen at close for a closed plan. */
export function planStats(token: string, dir: string = storeDir()): PlanStats {
  const plan = resolvePlan(dir, token);
  const db = dbFor(dir);
  const counts = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM interactions WHERE plan_id = ?) AS writes,
              (SELECT COUNT(DISTINCT session_id) FROM interactions WHERE plan_id = ?) AS sessions`,
    )
    .get(plan.id, plan.id) as { writes: number; sessions: number };
  return { ...statsRow(plan), ...counts };
}

export function allPlanStats(options: { all?: boolean; dir?: string } = {}): PlanStats[] {
  return listPlans(options).map((plan) => planStats(plan.id, options.dir ?? storeDir()));
}

function statsRow(plan: Plan): Omit<PlanStats, "writes" | "sessions"> {
  const reference = plan.closed ?? new Date().toISOString();
  const days = Math.max(0, Math.floor((Date.parse(reference) - Date.parse(plan.created)) / 86_400_000));
  return {
    id: plan.id,
    title: plan.title,
    status: plan.status,
    created: plan.created,
    updated: plan.updated,
    daysOpen: days,
    done: plan.steps.filter((s) => s.state === "done").length,
    total: plan.steps.length,
  };
}

export function formatStats(stats: PlanStats[]): string {
  if (stats.length === 0) return "No plans yet. Start one with /plan new <title>";
  return stats
    .map((s) => {
      const perStep = s.done === 0 ? "—" : (s.writes / s.done).toFixed(1);
      return [
        `${s.id} · ${s.status} · ${s.daysOpen} day(s) open · last edit ${day(s.updated)}`,
        `  writes ${s.writes} · sessions ${s.sessions} · steps ${s.done}/${s.total} done · ${perStep} writes per done step`,
        `  ${s.title}`,
      ].join("\n");
    })
    .join("\n\n");
}

/**
 * Compact context for the system prompt: what a session with no memory must know
 * the moment it starts. Null when the store has never been written to.
 */
export function storeBlock(dir: string = storeDir(), limit = 20): string | null {
  replayJournal(dir);
  const all = listPlans({ all: true, dir });
  if (all.length === 0) return null;
  const open = all.filter((plan) => plan.status !== "closed");
  const closed = all.length - open.length;
  const lines: string[] = [];
  if (open.length === 0) {
    lines.push("No open plans.");
  } else {
    lines.push(`${open.length} open plan(s):`);
    for (const plan of open.slice(0, limit)) {
      const done = plan.steps.filter((step) => step.state === "done").length;
      const next = plan.steps.find((step) => step.state !== "done");
      lines.push(
        `- ${plan.id} · ${plan.status} · ${done}/${plan.steps.length} done · last edit ${day(plan.updated)} · ` +
          `${next ? `next ${next.ordinal}. ${next.text}` : "no open steps"} · ${plan.title}`,
      );
    }
    if (open.length > limit) lines.push(`- and ${open.length - limit} more (see /plan list)`);
  }
  if (closed > 0) lines.push(`${closed} closed plan(s) stay ignored unless named by id.`);
  lines.push("Write through scripts/plan.ts or /plan; never edit the store by hand.");
  return lines.join("\n");
}

/** Markdown view written to plans/<id>/PLAN.md and printed by /plan show. */
export function renderPlan(plan: Plan): string {
  const done = plan.steps.filter((s) => s.state === "done").length;
  const lines: string[] = [
    `# ${plan.title}`,
    "",
    `**Id:** \`${plan.id}\` · **Status:** ${plan.status} · **Steps:** ${done}/${plan.steps.length} done`,
    `**Created:** ${day(plan.created)} · **Updated:** ${day(plan.updated)}${plan.closed ? ` · **Closed:** ${day(plan.closed)}` : ""}`,
    "",
    "## Goal",
    "",
    plan.goal === "" ? "_No goal recorded._" : plan.goal,
    "",
    "## Start",
    "",
    `Started ${day(plan.created)}.`,
    "",
    "## Steps",
    "",
  ];
  if (plan.steps.length === 0) lines.push("_No steps yet._");
  for (const step of plan.steps) {
    const box = step.state === "done" ? "[x]" : step.state === "doing" ? "[-]" : "[ ]";
    lines.push(`- ${box} ${step.ordinal}. ${step.text}`);
  }
  lines.push("", "## Notes", "");
  if (plan.notes.length === 0) lines.push("_No notes yet._");
  for (const note of plan.notes) lines.push(`- ${day(note.at)} · ${note.text}`);
  return lines.join("\n");
}

/** One line per plan for /plan list, with the write count from the audit table. */
export function formatList(plans: Plan[], dir: string = storeDir()): string {
  if (plans.length === 0) return "No plans yet. Start one with /plan new <title>";
  const db = dbFor(dir);
  const writes = db.prepare("SELECT COUNT(*) AS n FROM interactions WHERE plan_id = ?");
  return plans
    .map((plan) => {
      const done = plan.steps.filter((s) => s.state === "done").length;
      const next = plan.steps.find((s) => s.state !== "done");
      const count = (writes.get(plan.id) as { n: number }).n;
      return [
        `${plan.status.padEnd(6)} ${plan.id.padEnd(28)} ${`${done}/${plan.steps.length}`.padEnd(5)} ${day(plan.updated)}  ${plan.title}`,
        `         next: ${next ? `${next.ordinal}. ${next.text}` : "no open steps"} · ${count} write(s)`,
      ].join("\n");
    })
    .join("\n");
}
