// Puts the selected promptBuild option into the system prompt for this run.
// Off unless ~/.pi/prompt-build-config.json has promptBuild.enabled true and exactly one option on.
// A section that is on with zero options, or with more than one, prints the conflict and sets no section.
//
// The optional `promptBuild.recall` slice adds a second section, sections.prompt_build_recall:
// the last N me->you exchanges of the previous session in this directory, rendered by
// agent/scripts/get-last-session-id/get-last-session-id.py. Separate switch on purpose — a
// sixth promptBuild option would collide with the "exactly one option on" rule and kill the
// mode. Text is stable for a whole session (same previous file, same mtime), so it caches.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readPromptBuild } from "../../src/global-config.ts";
import type { PromptRecall } from "../../src/prompt-build.ts";

const execFileAsync = promisify(execFile);
const PI_ROOT = process.env.PI_REPO ?? path.join(homedir(), ".pi");
const RECALL_SCRIPT = path.join(PI_ROOT, "agent/scripts/get-last-session-id/get-last-session-id.py");

/** Rendered recall blocks, keyed by "<file>:<mtimeMs>:<interactions>:<maxChars>". */
const rendered = new Map<string, string>();

function show(ctx: ExtensionContext, answer: string): void {
  if (ctx.hasUI) ctx.ui.notify(answer);
  else writeSync(1, `${answer}\n`);
}

/** The newest .jsonl in the session dir that is not the file this run is writing. */
function previousSessionFile(sessionDir: string | undefined, currentFile: string | undefined): string | null {
  if (!sessionDir) return null;
  let names: string[];
  try {
    names = readdirSync(sessionDir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }
  const others = names.filter((name) => !currentFile || path.join(sessionDir, name) !== currentFile);
  if (others.length === 0) return null;
  let best: { file: string; mtimeMs: number } | null = null;
  for (const name of others) {
    const file = path.join(sessionDir, name);
    try {
      const stat = statSync(file);
      if (!best || stat.mtimeMs > best.mtimeMs) best = { file, mtimeMs: stat.mtimeMs };
    } catch {
      // a session deleted between readdir and stat is simply not a candidate
    }
  }
  return best?.file ?? null;
}

/** The rendered block for one session file, or null when the script says there is nothing. */
async function recallBlock(file: string, recall: PromptRecall, ctx: ExtensionContext): Promise<string | null> {
  if (!existsSync(RECALL_SCRIPT)) return null;
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const key = `${file}:${mtimeMs}:${recall.interactions}:${recall.maxChars}`;
  const cached = rendered.get(key);
  if (cached !== undefined) return cached === "" ? null : cached;

  const args = ["--session", file, "-n", String(recall.interactions)];
  if (recall.maxChars > 0) args.push("--max-chars", String(recall.maxChars));
  try {
    const { stdout } = await execFileAsync("python3", [RECALL_SCRIPT, ...args], {
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const body = stripSessionHead(stdout);
    const text = body.length > 0
      ? `Recap of the previous session in this directory (${path.basename(file)}). These are its last ${recall.interactions} exchanges, oldest first. Answer questions like "what did we work on last session" from this text — do not read session files to answer them.\n\n${body}`
      : "";
    rendered.set(key, text);
    return text.length > 0 ? text : null;
  } catch (error) {
    show(ctx, `promptBuild recall: ${(error as Error).message}`);
    rendered.set(key, "");
    return null;
  }
}

/** Drop the script's `session:` / `path:` header lines; keep the interaction blocks. */
function stripSessionHead(stdout: string): string {
  return stdout
    .split("\n")
    .filter((line) => !line.startsWith("session: ") && !line.startsWith("path:    "))
    .join("\n")
    .trim();
}

export default function registerPromptBuild(pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event, ctx) => {
    const setting = await readPromptBuild();
    if (!setting) {
      delete event.systemPromptOptions.sections.prompt_build;
      delete event.systemPromptOptions.sections.prompt_build_recall;
      return;
    }
    if (setting.conflict) show(ctx, setting.conflict);
    if (setting.conflict || setting.section === null) delete event.systemPromptOptions.sections.prompt_build;
    else event.systemPromptOptions.sections.prompt_build = setting.section;

    delete event.systemPromptOptions.sections.prompt_build_recall;
    if (!setting.recall) return;
    let sessionDir: string | undefined;
    try {
      sessionDir = ctx.sessionManager.getSessionDir();
    } catch {
      sessionDir = undefined;
    }
    const previous = previousSessionFile(sessionDir, ctx.sessionManager.getSessionFile());
    if (!previous) return;
    const block = await recallBlock(previous, setting.recall, ctx);
    if (block) event.systemPromptOptions.sections.prompt_build_recall = block;
  });
}
