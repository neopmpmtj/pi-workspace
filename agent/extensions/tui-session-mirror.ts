/**
 * tui-session-mirror.ts — keep the session JSONL copy up to date after each
 * final printed answer, without ever delaying the answer.
 *
 * Station: every completed turn_end, tools or not — the copy is one fork away,
 * so it neither waits for a tool-free answer nor delays the answer itself.
 * The standalone script does the copy:
 *
 *     agent/scripts/tui-session-mirror/tui_session_mirror.py --live --json --drive
 *
 * Speed is the constraint: the handler spawns a detached child and returns
 * immediately, so the turn is never blocked by I/O, gog, or Drive retries
 * (three per run, in the script). One run in flight at a time; a turn that
 * ends while a copy is running sets a dirty flag and triggers exactly one
 * more run when that copy exits — never a queue of runs.
 *
 * Off inside subagents. Failures stay out of the TUI: one line in
 * agent/logs/tui-session-mirror.log, written by the parent only for spawn
 * problems and for the finish line of each run.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(homedir(), ".pi", "agent", "scripts", "tui-session-mirror", "tui_session_mirror.py");
const LOG_FILE = join(homedir(), ".pi", "agent", "logs", "tui-session-mirror.log");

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
	let running = false;
	let dirty = false;
	let latestCwd: string | undefined;

	function launch(cwd: string | undefined, reason: string): void {
		const started = Date.now();
		const args = ["--live", "--json", "--drive"];
		if (cwd) args.push("--cwd", cwd);

		const child = spawn("python3", [SCRIPT, ...args], {
			detached: true,
			stdio: "ignore",
			env: process.env,
		});

		// Detached + unref: the agent can print the next prompt while this runs.
		child.unref();

		child.on("error", (error: unknown) => {
			running = false;
			const detail = error instanceof Error ? error.message : String(error);
			log(`[FAIL] spawn ${detail}`);
			if (dirty) {
				dirty = false;
				launch(latestCwd, "retry");
			}
		});

		child.on("exit", (code, signal) => {
			running = false;
			log(`[spawn] ${reason} pid=${child.pid} spawn=${Date.now() - started}ms exit=${code ?? signal}`);
			if (dirty) {
				dirty = false;
				launch(latestCwd, "dirty");
			}
		});
	}

	pi.on("turn_end", (event, ctx) => {
		if (isSubagent()) return;
		if (!existsSync(SCRIPT)) return;
		if (event.outcome !== "completed") return;

		const cwd = sessionCwd(ctx);
		latestCwd = cwd;

		if (running) {
			dirty = true;
			return;
		}
		running = true;
		launch(cwd, "turn_end");
	});
}
