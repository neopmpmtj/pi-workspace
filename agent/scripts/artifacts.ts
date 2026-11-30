// Artifacts registry — the one place every produced file is filed and indexed.
//
// Layout:  ~/.pi/artifacts/<agent>/<kind>/<file>
// Index:   ~/.pi/artifacts/<agent>/index.sqlite   (that agent's rows)
//          ~/.pi/artifacts/index.sqlite           (every agent, merged + per-agent summary)
//
//   save <file> --description "..." [--agent A] [--kind K] [--copy] [--tags T]
//   list [--agent A] [--kind K] [--search TEXT] [--limit N] [--json]
//   agents
//   get <id>
//   kinds
//
// `save` moves the file into the tree (unless --copy), or, when the file already
// sits inside the tree, only registers it. Kinds are inferred from the extension:
// tones-and-sounds, images, videos, documents, other.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync, copyFileSync, readFileSync, openSync, readSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const KINDS = ["tones-and-sounds", "voices", "images", "videos", "documents", "other"] as const;
export type Kind = (typeof KINDS)[number];

const EXT: Record<string, Kind> = {
  wav: "tones-and-sounds", mp3: "tones-and-sounds", ogg: "tones-and-sounds", opus: "tones-and-sounds",
  flac: "tones-and-sounds", m4a: "tones-and-sounds", aac: "tones-and-sounds", aiff: "tones-and-sounds",
  png: "images", jpg: "images", jpeg: "images", webp: "images", gif: "images", svg: "images", bmp: "images",
  mp4: "videos", mkv: "videos", mov: "videos", webm: "videos", avi: "videos",
  pdf: "documents", md: "documents", txt: "documents", docx: "documents", xlsx: "documents", csv: "documents",
  html: "documents", json: "documents", py: "documents", ts: "documents", tsx: "documents",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  probe TEXT
);
CREATE INDEX IF NOT EXISTS artifacts_agent_kind ON artifacts (agent, kind);
CREATE INDEX IF NOT EXISTS artifacts_sha ON artifacts (sha256);
CREATE TABLE IF NOT EXISTS agents (
  agent TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  last_write TEXT NOT NULL
);
`;

export function artifactsRoot(): string {
  return path.resolve(process.env.PI_ARTIFACTS_DIR ?? path.join(homedir(), ".pi", "artifacts"));
}

/** Kinds follow the file type, so a wav is never filed under images. */
export function kindOf(file: string): Kind {
  return EXT[path.extname(file).slice(1).toLowerCase()] ?? "other";
}

export function agentOf(fallback = "cos"): string {
  const explicit = process.env.PI_ARTIFACT_AGENT;
  if (explicit) return safe(explicit);
  const home = process.env.PI_CODING_AGENT_DIR;
  const name = home ? path.basename(path.resolve(home)) : "";
  return safe(name && name !== "agent" ? name : fallback);
}

const safe = (name: string): string =>
  name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "cos";

const sha256 = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** One line of technical fact, from the file itself — never a replacement for the description. */
export function probe(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase();
  try {
    if (ext === "wav") return probeWav(file);
    const out = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries",
        "stream=codec_name,width,height,sample_rate,channels:format=duration",
        "-of", "default=noprint_wrappers=1", file],
      { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const fields = Object.fromEntries(
      out.split("\n").map((line) => line.split("=") as [string, string]),
    );
    const parts: string[] = [];
    if (fields.codec_name) parts.push(`codec=${fields.codec_name}`);
    if (fields.width && fields.height) parts.push(`${fields.width}x${fields.height}`);
    if (fields.sample_rate) parts.push(`${fields.sample_rate} Hz`);
    if (fields.channels) parts.push(`${fields.channels} ch`);
    const seconds = Number(fields.duration); // images report N/A, which is not a duration
    if (Number.isFinite(seconds) && seconds > 0) parts.push(`${seconds.toFixed(3)} s`);
    return parts.join(" · ") || "unprobed";
  } catch {
    const bytes = statSync(file).size;
    return `unprobed · ${bytes} B`;
  }
}

/** WAV header only: no dependency on ffprobe for the type this workspace makes most. */
function probeWav(file: string): string {
  const fd = openSync(file, "r");
  try {
    // ffmpeg writes LIST/fact chunks first, so the data chunk can sit well past 64 bytes.
    const size = Math.min(statSync(file).size, 4096);
    const head = Buffer.alloc(size);
    readSync(fd, head, 0, size, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF") throw new Error("not RIFF");
    let channels = 0, rate = 0, bits = 0, offset = 12;
    while (offset + 8 <= head.length) {
      const id = head.toString("ascii", offset, offset + 4);
      const size = head.readUInt32LE(offset + 4);
      if (id === "fmt ") {
        channels = head.readUInt16LE(offset + 10);
        rate = head.readUInt32LE(offset + 12);
        bits = head.readUInt16LE(offset + 22);
      }
      if (id === "data") {
        const seconds = rate ? size / (rate * channels * (bits / 8)) : 0;
        return `${seconds.toFixed(3)} s · ${rate} Hz · ${channels} ch · ${bits}-bit PCM`;
      }
      offset += 8 + size + (size % 2);
    }
    return "WAV header without a data chunk";
  } finally {
    closeSync(fd);
  }
}

/** Point an existing row at the file as it is now: bytes, hash, description, tags, probe. */
function updateRow(
  a: DatabaseSync,
  r: DatabaseSync,
  id: number,
  target: string,
  digest: string,
  description: string,
  tags: string,
  agent: string,
): Row {
  const now = new Date().toISOString();
  const bytes = statSync(target).size;
  const probeText = probe(target);
  const cleanTags = tags.trim();
  a.prepare(
    "UPDATE artifacts SET bytes = ?, sha256 = ?, description = ?, tags = ?, probe = ?, created_at = ? WHERE id = ?",
  ).run(bytes, digest, description, cleanTags, probeText, now, id);
  r.prepare(
    "UPDATE artifacts SET bytes = ?, sha256 = ?, description = ?, tags = ?, probe = ?, created_at = ? WHERE agent = ? AND path = ?",
  ).run(bytes, digest, description, cleanTags, probeText, now, agent, target);
  const total = a.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM artifacts").get() as { n: number; b: number };
  r.prepare("UPDATE agents SET count = ?, bytes = ?, last_write = ? WHERE agent = ?").run(
    Number(total.n), Number(total.b), now, agent,
  );
  return a.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as unknown as Row;
}

function openDb(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return db;
}

export interface Row {
  id: number;
  agent: string;
  kind: string;
  filename: string;
  path: string;
  bytes: number;
  sha256: string;
  created_at: string;
  description: string;
  tags: string;
  probe: string | null;
}

export interface SaveInput {
  file: string;
  description: string;
  agent?: string;
  kind?: Kind;
  tags?: string;
  copy?: boolean;
  refresh?: boolean;
  root?: string;
}

export interface SaveResult {
  status: "saved" | "registered" | "updated" | "duplicate";
  row: Row;
  agentDb: string;
  rootDb: string;
  note?: string;
}

export function save(input: SaveInput): SaveResult {
  const root = path.resolve(input.root ?? artifactsRoot());
  const source = path.resolve(input.file);
  if (!existsSync(source)) throw new Error(`no such file: ${source}`);
  const description = input.description.trim();
  if (!description) throw new Error("--description is required: one sentence about what this file is");

  const agent = safe(input.agent ?? agentOf());
  const kind: Kind = input.kind ?? kindOf(source);
  const digest = sha256(source);

  // Already inside the tree? Then this is a registration, not a move.
  const inside = source.startsWith(path.join(root, agent) + path.sep);
  const targetDir = path.join(root, agent, kind);
  mkdirSync(targetDir, { recursive: true });
  const target = inside ? source : path.join(targetDir, path.basename(source));

  const agentDb = path.join(root, agent, "index.sqlite");
  const rootDb = path.join(root, "index.sqlite");
  const a = openDb(agentDb);
  const r = openDb(rootDb);
  try {
    const byPath = a.prepare("SELECT * FROM artifacts WHERE path = ?").get(target) as unknown as Row | undefined;
    const bySha = a
      .prepare("SELECT * FROM artifacts WHERE sha256 = ? ORDER BY id LIMIT 1")
      .get(digest) as unknown as Row | undefined;
    // --refresh re-describes/re-probes the row that already holds this content.
    if (bySha && (!byPath || byPath.sha256 === digest) && input.refresh && byPath) {
      const row = updateRow(a, r, byPath.id, target, digest, description, input.tags ?? "", agent);
      return { status: "updated", row, agentDb, rootDb, note: "--refresh" };
    }
    // Same content already filed (same path, or under another name) -> nothing to do.
    if (bySha && (!byPath || byPath.sha256 === digest)) {
      return { status: "duplicate", row: bySha, agentDb, rootDb, note: "same content already filed" };
    }

    if (!inside) {
      if (input.copy) copyFileSync(source, target);
      else renameSync(source, target);
    }

    // A fixed output path (a palette's OUTPUT) re-rendered with new settings: the
    // row follows the file instead of failing on the UNIQUE path.
    if (byPath) {
      const row = updateRow(a, r, byPath.id, target, digest, description, input.tags ?? "", agent);
      return { status: "updated", row, agentDb, rootDb, note: "same path, new content" };
    }

    const now = new Date().toISOString();
    const row = {
      agent,
      kind,
      filename: path.basename(target),
      path: target,
      bytes: statSync(target).size,
      sha256: digest,
      created_at: now,
      description,
      tags: (input.tags ?? "").trim(),
      probe: probe(target),
    };
    const insert = `INSERT INTO artifacts (agent, kind, filename, path, bytes, sha256, created_at, description, tags, probe)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    const params = [row.agent, row.kind, row.filename, row.path, row.bytes, row.sha256, row.created_at, row.description, row.tags, row.probe];
    a.prepare(insert).run(...params);
    r.prepare(insert).run(...params);

    const id = Number((a.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
    const total = a.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM artifacts").get() as { n: number; b: number };
    r.prepare(
      "INSERT INTO agents (agent, path, count, bytes, last_write) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(agent) DO UPDATE SET path = excluded.path, count = excluded.count, bytes = excluded.bytes, last_write = excluded.last_write",
    ).run(agent, path.join(root, agent), Number(total.n), Number(total.b), now);

    const saved = a.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as unknown as Row;
    return { status: inside ? "registered" : "saved", row: saved, agentDb, rootDb };
  } finally {
    a.close();
    r.close();
  }
}

export interface ListQuery {
  agent?: string;
  kind?: string;
  search?: string;
  limit?: number;
  root?: string;
}

/** Reads the root index: one row per artifact, every agent, so a search spans all of them. */
export function list(query: ListQuery = {}): Row[] {
  const rootDb = path.join(path.resolve(query.root ?? artifactsRoot()), "index.sqlite");
  if (!existsSync(rootDb)) return [];
  const db = new DatabaseSync(rootDb);
  try {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.agent) { where.push("agent = ?"); params.push(safe(query.agent)); }
    if (query.kind) { where.push("kind = ?"); params.push(query.kind); }
    if (query.search) {
      where.push("(description LIKE ? OR filename LIKE ? OR tags LIKE ? OR probe LIKE ?)");
      const like = `%${query.search}%`;
      params.push(like, like, like, like);
    }
    params.push(query.limit ?? 20);
    return db
      .prepare(
        `SELECT * FROM artifacts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
      )
      .all(...params) as unknown as Row[];
  } finally {
    db.close();
  }
}

export interface AgentRow {
  agent: string;
  path: string;
  count: number;
  bytes: number;
  last_write: string;
}

export function agents(root?: string): AgentRow[] {
  const rootDb = path.join(path.resolve(root ?? artifactsRoot()), "index.sqlite");
  if (!existsSync(rootDb)) return [];
  const db = new DatabaseSync(rootDb);
  try {
    return db.prepare("SELECT * FROM agents ORDER BY agent").all() as unknown as AgentRow[];
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function usage(): string {
  return `Artifacts registry (/tone → /save-artifact in an agent).

  artifacts save <file> --description "one sentence" [--agent A] [--kind K] [--tags a,b] [--copy] [--refresh]
  artifacts list [--agent A] [--kind K] [--search TEXT] [--limit N] [--json]
  artifacts agents [--json]
  artifacts get <id> [--json]
  artifacts kinds

Root: ${artifactsRoot()}   (override with PI_ARTIFACTS_DIR)
Kinds: ${KINDS.join(", ")} — inferred from the extension unless --kind is given
(a spoken prompt is a .wav too, so audio-creator passes --kind voices explicitly).
A file already inside the tree is registered, not moved. Same content twice is skipped;
a fixed output path re-rendered with new content updates its row instead of failing.`;
}

function human(row: Row): string {
  const when = row.created_at.slice(0, 16).replace("T", " ");
  const size =
    row.bytes < 1024
      ? `${row.bytes} B`
      : row.bytes < 1024 * 1024
        ? `${Math.round(row.bytes / 102.4) / 10} KB`
        : `${(row.bytes / 1024 / 1024).toFixed(1)} MB`;
  return `#${row.id}  ${when}  ${row.agent}/${row.kind}  ${row.filename}  ${size}\n      ${row.description}${row.probe ? `\n      ${row.probe}` : ""}\n      ${row.path}`;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const json = rest.includes("--json");
  const positional = rest.filter((a) => !a.startsWith("--") && !isFlagValue(rest, a));
  try {
    if (!command || command === "--help" || command === "-h" || command === "help") {
      console.log(usage());
      return 0;
    }
    if (command === "save") {
      const file = positional[0];
      if (!file) throw new Error("save needs a file path");
      const result = save({
        file,
        description: flag(rest, "description") ?? "",
        agent: flag(rest, "agent"),
        kind: flag(rest, "kind") as Kind | undefined,
        tags: flag(rest, "tags"),
        copy: rest.includes("--copy"),
        refresh: rest.includes("--refresh"),
      });
      if (json) console.log(JSON.stringify(result, null, 2));
      else if (result.status === "duplicate") console.log(`= duplicate: ${result.row.path}\n  ${result.row.description}`);
      else {
        const verb = { saved: "saved", registered: "registered", updated: "updated" }[result.status] ?? result.status;
        console.log(`${verb}: ${result.row.path}\n  ${human(result.row)}`);
      }
      return 0;
    }
    if (command === "list") {
      const rows = list({
        agent: flag(rest, "agent"),
        kind: flag(rest, "kind"),
        search: flag(rest, "search"),
        limit: flag(rest, "limit") ? Number(flag(rest, "limit")) : undefined,
      });
      if (json) console.log(JSON.stringify(rows, null, 2));
      else if (!rows.length) console.log("no artifacts yet");
      else console.log(rows.map(human).join("\n"));
      return 0;
    }
    if (command === "agents") {
      const rows = agents();
      if (json) console.log(JSON.stringify(rows, null, 2));
      else if (!rows.length) console.log("no agents have filed anything yet");
      else for (const a of rows) console.log(`${a.agent.padEnd(18)} ${String(a.count).padStart(5)} files  ${(a.bytes / 1024 / 1024).toFixed(1)} MB  last ${a.last_write.slice(0, 16).replace("T", " ")}\n${"".padEnd(18)} ${a.path}`);
      return 0;
    }
    if (command === "get") {
      const id = Number(positional[0]);
      if (!Number.isFinite(id)) throw new Error("get needs a numeric id");
      const found = list({ limit: 1_000_000 }).find((row) => row.id === id);
      if (!found) throw new Error(`no artifact #${id}`);
      console.log(json ? JSON.stringify(found, null, 2) : human(found));
      return 0;
    }
    if (command === "kinds") {
      console.log(KINDS.join("\n"));
      return 0;
    }
    throw new Error(`unknown command ${command}\n\n${usage()}`);
  } catch (error) {
    console.error(`[FAIL] ${(error as Error).message}`);
    return 1;
  }
}

/** True when the token is the value of a flag, so it is not mistaken for the file path. */
function isFlagValue(args: string[], token: string): boolean {
  const i = args.indexOf(token);
  return i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--copy" && args[i - 1] !== "--json";
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exitCode = main(process.argv.slice(2));
}
