// Reads ~/.pi/prompt_build_config.py — a real Python module, not JSON.
//
// The agent cannot import Python, so the file is evaluated in a `python3` subprocess and
// returned as JSON (one stat per read; python runs only when the file's mtime changed).
// A broken module is never fatal: it comes back as an error string and the callers degrade
// to "no prompt_build section".
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** The module's data, as read from Python. */
export interface PromptBuildFile {
  enabled: boolean;
  /** The one selected mode name, or "" when none. */
  selected: string;
  modes: Record<string, { prompt: string; config: Record<string, unknown> }>;
  recall: Record<string, unknown> | null;
}

/** A read attempt: the data, or the reason it could not be read. */
export type PromptBuildRead = { ok: true; file: PromptBuildFile } | { ok: false; error: string };

/** The probe: evaluate the module, whitelist four names, print JSON. */
const PROBE = String.raw`
import importlib.util, json, sys, traceback
path = sys.argv[1]
spec = importlib.util.spec_from_file_location("prompt_build_config", path)
module = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(module)
except Exception:
    traceback.print_exc()
    sys.exit(3)
payload = {
    "enabled": bool(getattr(module, "ENABLED", True)),
    "selected": getattr(module, "SELECTED", "") or "",
    "modes": getattr(module, "MODES", {}) or {},
    "recall": getattr(module, "RECALL", None),
}
try:
    sys.stdout.write(json.dumps(payload))
except TypeError as error:
    sys.stderr.write("prompt_build_config.py must hold JSON-serialisable data: %s\n" % error)
    sys.exit(4)
`;

/** One entry per file path: the mtime it was read at, and what it said. */
const cache = new Map<string, { mtimeMs: number; read: PromptBuildRead }>();

/** Read the module, or report why not. Never throws. */
export async function readPromptBuildFile(file: string): Promise<PromptBuildRead> {
  let mtimeMs: number;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch {
    return { ok: false, error: `${file} does not exist` };
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.read;

  let read: PromptBuildRead;
  try {
    const { stdout } = await execFileAsync("python3", ["-c", PROBE, file], { timeout: 10_000 });
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    read = { ok: true, file: normalize(parsed) };
  } catch (error) {
    read = { ok: false, error: pythonReason(error) };
  }
  cache.set(file, { mtimeMs, read });
  return read;
}

/** Forget the cached read for one path (after a write). */
export function forgetPromptBuildFile(file: string): void {
  cache.delete(file);
}

function normalize(parsed: Record<string, unknown>): PromptBuildFile {
  const rawModes = parsed.modes && typeof parsed.modes === "object" && !Array.isArray(parsed.modes)
    ? parsed.modes as Record<string, unknown>
    : {};
  const modes: PromptBuildFile["modes"] = {};
  for (const [name, value] of Object.entries(rawModes)) {
    const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    const config = body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? body.config as Record<string, unknown>
      : {};
    modes[name] = { prompt, config };
  }
  const recall = parsed.recall && typeof parsed.recall === "object" && !Array.isArray(parsed.recall)
    ? parsed.recall as Record<string, unknown>
    : null;
  return {
    enabled: parsed.enabled === true,
    selected: typeof parsed.selected === "string" ? parsed.selected : "",
    modes,
    recall,
  };
}

/** The useful part of a python failure: the last stderr line, or the message. */
function pythonReason(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr === "string" && stderr.trim().length > 0) {
    const lines = stderr.trim().split("\n").filter((line) => line.trim().length > 0);
    return `python3: ${lines[lines.length - 1]}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Rewrite only the two machine-owned assignments, keeping every other byte of the file
 * (comments, blank lines, the prompt bodies). Returns the new text; the caller writes it.
 * Throws when the file does not have the assignments on lines of their own.
 */
export function rewriteSelection(text: string, next: { enabled?: boolean; selected?: string }): string {
  let out = text;
  if (next.enabled !== undefined) {
    out = replaceAssignment(out, "ENABLED", next.enabled ? "True" : "False");
  }
  if (next.selected !== undefined) {
    out = replaceAssignment(out, "SELECTED", JSON.stringify(next.selected));
  }
  return out;
}

/** `NAME = value  # note` → `NAME = <value><kept note>`; the note survives. */
function replaceAssignment(text: string, name: string, literal: string): string {
  const pattern = new RegExp(`^(\\s*${name}\\s*=\\s*)([^\\n#]*?)(\\s*#[^\\n]*)?$`, "m");
  if (!pattern.test(text)) {
    throw new Error(`prompt_build_config.py has no single-line ${name} = … assignment to rewrite`);
  }
  return text.replace(pattern, (_match, head: string, _value: string, note: string | undefined) => {
    return `${head}${literal}${note ?? ""}`;
  });
}
