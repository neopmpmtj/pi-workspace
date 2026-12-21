// The plan database: schema + connection. Node's built-in SQLite, no deps.
//
// plans.sqlite is machine-local on purpose (see .gitignore): the journal file
// beside it is the durable record, and the database is rebuilt from it.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS plans (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  goal        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL CHECK (status IN ('active', 'paused', 'closed')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  closed_at   TEXT
);

CREATE TABLE IF NOT EXISTS steps (
  plan_id     TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  ordinal     INTEGER NOT NULL,
  text        TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('todo', 'doing', 'done')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (plan_id, ordinal)
);

CREATE TABLE IF NOT EXISTS notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id     TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  at          TEXT NOT NULL,
  text        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS interactions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id     TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  session_id  TEXT NOT NULL,
  actor       TEXT NOT NULL,
  verb        TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal (
  line_no     INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  plan_id     TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  actor       TEXT NOT NULL,
  verb        TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT ''
);

-- The work journal: timestamped snippets and the shift boundaries (in/out).
-- Independent of a plan; line_no mirrors entries.jsonl so it rebuilds the same way.
CREATE TABLE IF NOT EXISTS entries (
  line_no     INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('in', 'out', 'note', 'task', 'reminder', 'event', 'plan')),
  text        TEXT NOT NULL DEFAULT '',
  ref         TEXT NOT NULL DEFAULT '',
  session_id  TEXT NOT NULL,
  actor       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS steps_by_plan ON steps(plan_id, ordinal);
CREATE INDEX IF NOT EXISTS interactions_by_plan ON interactions(plan_id, at);
CREATE INDEX IF NOT EXISTS interactions_by_session ON interactions(session_id, at);
CREATE INDEX IF NOT EXISTS notes_by_plan ON notes(plan_id, at);
CREATE INDEX IF NOT EXISTS entries_by_at ON entries(at);
`;

export function planDbPath(dir: string): string {
  return path.join(dir, "plans.sqlite");
}

export function openPlanDb(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(planDbPath(dir));
  db.exec(SCHEMA);
  migrateEntries(db);
  return db;
}

/**
 * An older database has the three-kind entries table with no ref column. The table is
 * derived state - entries.jsonl is the durable record - so dropping it is safe: the
 * next replayEntries() rebuilds every row from the file.
 */
function migrateEntries(db: DatabaseSync): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'entries'").get() as
    | { sql?: string }
    | undefined;
  const sql = row?.sql ?? "";
  if (sql.includes("'task'") && /\bref\b/.test(sql)) return;
  db.exec(`DROP TABLE IF EXISTS entries;
CREATE TABLE entries (
  line_no     INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('in', 'out', 'note', 'task', 'reminder', 'event', 'plan')),
  text        TEXT NOT NULL DEFAULT '',
  ref         TEXT NOT NULL DEFAULT '',
  session_id  TEXT NOT NULL,
  actor       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS entries_by_at ON entries(at);`);
}

/** Both the live path and the test suite go through here. */
export function storeDir(override?: string): string {
  if (override) return override;
  const fromEnv = process.env.PI_PLAN_DIR;
  if (fromEnv && fromEnv.trim() !== "") return fromEnv;
  return path.join(import.meta.dirname, "..", "plans");
}
