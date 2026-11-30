// /say — synthesize a short spoken phrase and file it as an artifact.
//
// Glue only. The synthesis is scripts/say.py (piper, espeak fallback) and the filing
// is the shared registry CLI. This path is deliberately independent of
// ~/.pi/agent/scripts/speech/speak.sh: that seam speaks to the user, this one writes
// clips an app plays back. Do not merge them.
//
//   /say "Welcome, enter your password"
//   /say --voice pt_PT-tugão-medium --length-scale 1.2 "Introduza a palavra-passe"
//   /say --espeak --out /tmp/x.wav "fallback check"
//   /say --no-save "draft only"
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
const HOME = path.resolve(import.meta.dirname, "../..");
const SAY = path.join(HOME, "scripts", "say.py");
const CONFIG = path.join(HOME, "config", "voice.config.py");
const REGISTRY = path.join(process.env.HOME ?? "", ".pi/agent/scripts/artifacts.ts");
const ARTIFACTS = path.resolve(process.env.PI_ARTIFACTS_DIR ?? path.join(process.env.HOME ?? "", ".pi/artifacts"));

const HELP = `Synthesize a short spoken phrase into the artifacts tree. No model turn.

/say "Welcome, enter your password"
/say --voice pt_PT-tugão-medium "Introduza a palavra-passe"
/say --length-scale 1.3 "Please look at the camera"     slower, clearer
/say --out /tmp/draft.wav "draft only"                  exact path, not filed
/say --word-gap 300 "VAMOS CARMITA SAI DA CAMA"      one word at a time, evenly spaced
/say --no-save "render but keep it out of the index"
/say --espeak "fallback engine"                          robotic, for a placeholder only

Voices installed: en_US-lessac-medium, pt_PT-tugão-medium (see config/voice.config.py).
Each clip is filed as ~/.pi/artifacts/audio-creator/voices/ and indexed with kind
"voices", so /artifacts --kind voices --search password finds it later.
This path never touches speak.sh: the agent's own speech is unaffected.`;

export default function registerVoice(pi: ExtensionAPI): void {
  pi.registerCommand("say", {
    description: 'Synthesize a spoken phrase into ~/.pi/artifacts/audio-creator/voices: /say "Welcome, enter your password"',
    handler: async (args, ctx) => {
      if (!args.trim() || args.trim() === "--help") return say(pi, ctx, HELP);
      const parsed = parseSay(args);
      if ("error" in parsed) return fail(pi, ctx, parsed.error);
      const result = await call(["python3", SAY, "--config", CONFIG, ...parsed.argv]);
      if (result.code !== 0) return fail(pi, ctx, reason(result));
      const lines = result.stdout.trim().split("\n");
      const receipt = parsed.noSave ? [] : await file(lines[0] ?? "", parsed.description);
      say(pi, ctx, [...lines, ...receipt].join("\n"));
    },
  });

  pi.registerTool({
    name: "say_phrase",
    label: "Say phrase",
    description:
      "Synthesize a short spoken phrase (prompt/announcement) to a WAV artifact and index it. Use for app playback clips such as 'Welcome, enter your password'. Not for the agent's own replies.",
    parameters: Type.Object({
      text: Type.String({ description: "The phrase to speak. One sentence, under 240 characters." }),
      voice: Type.Optional(Type.String({ description: "piper voice: en_US-lessac-medium (default) or pt_PT-tugão-medium" })),
      length_scale: Type.Optional(Type.Number({ description: "Speaking rate; 1.0 is the voice's pace, 1.3 slower" })),
      save: Type.Optional(Type.Boolean({ description: "File it in the artifacts index (default true)" })),
    }),
    async execute(_id, params) {
      const argv = [params.text];
      if (params.voice) argv.push("--voice", params.voice);
      if (params.length_scale) argv.push("--length-scale", String(params.length_scale));
      const result = await call(["python3", SAY, "--config", CONFIG, ...argv]);
      if (result.code !== 0) {
        return { content: [{ type: "text" as const, text: reason(result) }], details: { exitCode: result.code } };
      }
      const lines = result.stdout.trim().split("\n");
      const receipt = params.save === false ? [] : await file(lines[0] ?? "", params.text);
      return {
        content: [{ type: "text" as const, text: [...lines, ...receipt].join("\n") }],
        details: { exitCode: 0 },
      };
    },
  });
}

/** "<path>: <seconds>s ..." -> filed row for that path. */
async function file(receipt: string, text: string): Promise<string[]> {
  const file = receipt.split(":")[0]?.trim() ?? "";
  if (!file.endsWith(".wav") || !path.resolve(file).startsWith(ARTIFACTS + path.sep)) return [];
  const description = `spoken prompt: "${text.trim().replace(/\s+/g, " ")}"`;
  const result = await call([
    "node", "--experimental-strip-types", REGISTRY, "save", file,
    "--agent", "audio-creator", "--kind", "voices",
    "--description", description, "--tags", "voice,phrase",
  ]);
  const line = result.stdout.split("\n")[0]?.trim() ?? "";
  if (result.code !== 0) return [`[FAIL] could not file the phrase: ${reason(result)}`];
  if (line.startsWith("= duplicate")) return [`${line} — nothing new indexed`];
  return /^(saved|registered|updated):/.test(line) ? [line] : [];
}

type Parsed = { argv: string[]; description: string; noSave: boolean } | { error: string };

function parseSay(raw: string): Parsed {
  const tokens = (raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((t) =>
    t.replace(/^["']|["']$/g, ""),
  );
  const words: string[] = [];
  const argv: string[] = [];
  let noSave = false;
  const valued = new Set(["--out", "--voice", "--length-scale", "--config"]);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--no-save") {
      noSave = true;
      continue;
    }
    if (token === "--espeak") {
      argv.push("--espeak");
      continue;
    }
    if (token === "--word-gap") {
      const value = tokens[++i];
      if (value === undefined) return { error: "--word-gap needs milliseconds, e.g. --word-gap 300" };
      argv.push("--word-gap", value);
      continue;
    }
    if (valued.has(token)) {
      const value = tokens[++i];
      if (value === undefined) return { error: `${token} needs a value` };
      if (token === "--config") continue; // this extension always passes its own config
      argv.push(token, value);
      continue;
    }
    if (token.startsWith("--")) return { error: `unknown flag ${token}. Try /say --help` };
    words.push(token);
  }
  const text = words.join(" ").trim();
  if (!text) return { error: 'nothing to say. Usage: /say "Welcome, enter your password"' };
  argv.unshift(text);
  return { argv, description: text, noSave };
}

function call(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const [command, ...rest] = argv;
  return run(command, rest, { maxBuffer: 16 * 1024 * 1024 }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code?: number; stdout?: string; stderr?: string; message?: string }) => ({
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr || error.message || "command failed",
    }),
  );
}

/** The tools print their own "[FAIL]"; never double it. */
function reason(result: { code: number; stderr: string }): string {
  return result.stderr.trim().replace(/^\[FAIL\]\s*/, "") || `exit ${result.code}`;
}

function say(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  if (!ctx.hasUI) process.stdout.write(`${text}\n`);
  pi.sendMessage({ customType: "audio-creator-voice", content: text, display: true }, { triggerTurn: false });
}

function fail(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  console.error(`[FAIL] ${text}`);
  if (!ctx.hasUI) process.exitCode = 1;
  pi.sendMessage({ customType: "audio-creator-voice", content: `[FAIL] ${text}`, display: true }, { triggerTurn: false });
}
