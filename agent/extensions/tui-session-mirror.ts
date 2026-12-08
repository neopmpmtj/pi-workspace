/**
 * tui-session-mirror.ts — keep the session JSONL copy up to date after each
 * final printed answer.
 *
 * Station: turn_end (completed, no tool results) — the same moment
 * speech-reply speaks. The standalone script does the copy:
 *
 *     agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json --drive
 *
 * Why: Pedro reads long TUI sessions from the mirror and from Drive. Waiting
 * for a hand-run leaves the copy behind. The script stays standalone; this
 * file only calls it. Drive retries (three per run) live in the script. A
 * missing gog account fails quietly and tries again on the next final answer.
 *
 * Off inside subagents. Failures stay out of the TUI: one line in
 * agent/logs/tui-session-mirror.log.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(homedir(), ".pi", "agent", "scripts", "tui-session-mirror", "tui_session_mirror.py");
const LOG_FILE = join(homedir(), ".pi", "agent", "logs", "tui-session-mirror.log");
const TIMEOUT_MS = 60_000;

function isSubagent(): boolean {
	return Object.keys(process.env).some((k) => k.startsWith("PI_SUBAGENT_"));
}

function log(line: string): void {
	try {
		mkdirSync(dirname(LOG_FILE), { recursive: true });
		appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
	} catch {
		/* logging must never break the turn */
	}
}

function sessionCwd(ctx: unknown): string | undefined {
	const cwd = (ctx as { cwd?: unknown } | undefined)?.cwd;
	return typeof cwd === "string" && cwd.trim() ? cwd : undefined;
}

export default function (pi: ExtensionAPI) {
	let queue: Promise<unknown> = Promise.resolve();

	pi.on("turn_end", (event, ctx) => {
		if (isSubagent()) return;
		if (!existsSync(SCRIPT)) return;
		if (event.outcome !== "completed") return;
		if (event.toolResults.length > 0) return;

		const cwd = sessionCwd(ctx);
		const args = ["--live", "--json", "--drive"];
		if (cwd) args.push("--cwd", cwd);

		queue = queue.then(async () => {
			const result = await pi.exec("python3", [SCRIPT, ...args], { timeout: TIMEOUT_MS }).catch((error: unknown) => {
				const detail = error instanceof Error ? error.message : String(error);
				log(`[FAIL] exec ${detail}`);
				return undefined;
			});
			if (!result) return;
			if (result.code !== 0) {
				const detail = (result.stderr || result.stdout || "").trim().split("\n").pop() || `exit ${result.code}`;
				log(`[FAIL] ${detail}`);
			}
		});
	});
}
