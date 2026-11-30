// Pi extension for audio-creator: the whole audio surface, in two entry points.
//
//   /tone                     render the palette in config/tone.config.py
//   /tone --pitch-khz 3.1     render once with a flag, without saving it
//   /tone --set REPEAT=2      save a lever to the palette, then render
//   /tone --show              print the palette with line numbers
//   make_tone                 the same thing as a tool, for chat turns
//
// The synthesis itself is NOT here. One engine generates every cue in this
// workspace: ~/.pi/apps-scripts/make-tone-ding/make-tone-ding.py, reached through
// its launcher (or by python3 when the launcher is not on PATH). This extension
// only parses arguments, edits the palette, and shells out — so the documented
// levers are documented in exactly one place.
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
const HOME = path.resolve(import.meta.dirname, "../..");
const ENGINE = path.join(process.env.HOME ?? "", ".pi/apps-scripts/make-tone-ding/make-tone-ding.py");
const PALETTE = path.join(HOME, "config/tone.config.py");
const SOUNDS = path.join(HOME, "sounds");
// Every successful render of the palette's OUTPUT is filed here automatically.
const REGISTRY = path.join(process.env.HOME ?? "", ".pi/agent/scripts/artifacts.ts");
const ARTIFACTS = path.resolve(process.env.PI_ARTIFACTS_DIR ?? path.join(homedir(), ".pi", "artifacts"));
const AGENT = "audio-creator";

// Levers the palette may hold, in the order /tone --show and /tone --help list them.
const LEVERS = [
  "PITCH_KHZ",
  "PITCH_STEP_SEMITONES",
  "DURATION_MS",
  "REPEAT",
  "GAP_MS",
  "PARTIALS",
  "MAIN_TAU_MS",
  "ATTACK_MS",
  "RELEASE_MS",
  "TARGET_RMS",
  "LIMITER",
  "KNEE",
  "CEILING",
  "SAMPLE_RATE",
  "OUTPUT",
] as const;

// CLI flag -> one-off override, passed straight through to the engine.
const FLAGS: Record<string, string> = {
  "--pitch-khz": "--pitch-khz",
  "--step": "--step",
  "--duration": "--duration",
  "--repeat": "--repeat",
  "--gap": "--gap",
  "--rms": "--rms",
  "--out": "--out",
  "--config": "--config",
};

const HELP = `Render a bell/tone cue WAV. No model turn.

/tone                                  render the palette (config/tone.config.py)
/tone --pitch-khz 3.1 --repeat 1       render once with flags; nothing is saved
/tone --set REPEAT=2 --set GAP_MS=80   save levers to the palette, then render
/tone --set PITCH_KHZ=3.1 --no-render  save only
/tone --show                           print the palette with line numbers
/tone --help                           this text

Rendering to the palette's OUTPUT files the result in ~/.pi/artifacts/audio-creator/
tones-and-sounds/ and indexes it with a description built from the render summary.
Re-rendering the same sound is refused as a duplicate, so the index does not grow.
A render to any other --out path is an experiment and is not filed. Use --no-save
to render the palette without filing.

One-off flags (not saved): --pitch-khz --step --duration --repeat --gap --rms --out --config
Palette levers: ${LEVERS.join(", ")}
Engine: ${ENGINE}
Palette: ${PALETTE}
Sounds: ${SOUNDS}`;

type Rendered = { code: number; stdout: string; stderr: string };

export default function registerTone(pi: ExtensionAPI): void {
  const render = async (argv: string[]): Promise<Rendered> => {
    const full = [ENGINE, "--config", PALETTE, ...argv];
    try {
      const { stdout, stderr } = await run("python3", full, { maxBuffer: 4 * 1024 * 1024 });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        code: typeof failed.code === "number" ? failed.code : 1,
        stdout: failed.stdout ?? "",
        stderr: failed.stderr || failed.message || "engine failed",
      };
    }
  };

  pi.registerCommand("tone", {
    description:
      "Render a bell/tone WAV from config/tone.config.py: /tone · /tone --set REPEAT=2 · /tone --show · /tone --help",
    handler: async (args, ctx) => {
      const parsed = parseArgs(args);
      if (parsed.kind === "help") return say(pi, ctx, HELP);
      if (parsed.kind === "show") return say(pi, ctx, await showPalette());
      if (parsed.kind === "error") return fail(pi, ctx, parsed.message);

      const saved = parsed.sets.length ? await applySets(parsed.sets) : [];
      if (parsed.noRender) {
        return say(pi, ctx, `Saved to ${PALETTE}:\n${saved.join("\n")}\nNot rendered (--no-render).`);
      }
      const result = await render(parsed.argv);
      const text = [saved.length ? `Saved to ${PALETTE}:\n${saved.join("\n")}` : "", result.stdout.trim(), result.stderr.trim()]
        .filter(Boolean)
        .join("\n");
      if (result.code !== 0) return fail(pi, ctx, text || `engine exited ${result.code}`);
      const receipt = parsed.noSave ? "" : await file(result.stdout);
      say(pi, ctx, [text, receipt].filter(Boolean).join("\n"));
    },
  });

  pi.registerTool({
    name: "make_tone",
    label: "Make tone",
    description:
      "Render a bell/tone cue WAV with the shared make-tone-ding engine. Omit everything to re-render the saved palette. Levers: pitch_khz (fundamental, kHz), duration_ms, repeat, gap_ms, step (semitones per strike), target_rms, out (absolute path), config (absolute path to another .py palette). Set save=true to persist the given levers into this agent's palette before rendering.",
    parameters: Type.Object({
      pitch_khz: Type.Optional(Type.Number({ description: "Fundamental in kilohertz, e.g. 2.637 (E7), 0.882 (old beep)" })),
      duration_ms: Type.Optional(Type.Number({ description: "Span of one ding in ms, e.g. 300" })),
      repeat: Type.Optional(Type.Number({ description: "How many dings, e.g. 4" })),
      gap_ms: Type.Optional(Type.Number({ description: "Silence between dings in ms, e.g. 50" })),
      step: Type.Optional(Type.Number({ description: "Pitch offset per strike in semitones, e.g. 4 for rising" })),
      target_rms: Type.Optional(Type.Number({ description: "Loudness in 16-bit units, e.g. 5700" })),
      out: Type.Optional(Type.String({ description: "Absolute output path; omit to use the palette's OUTPUT" })),
      config: Type.Optional(Type.String({ description: "Absolute path to another palette .py file" })),
      save: Type.Optional(Type.Boolean({ description: "Persist the levers given here into the palette before rendering" })),
    }),
    async execute(_id, params) {
      const argv: string[] = [];
      const sets: [string, string][] = [];
      const map: [string | undefined, string, string][] = [
        [params.pitch_khz?.toString(), "PITCH_KHZ", "--pitch-khz"],
        [params.duration_ms?.toString(), "DURATION_MS", "--duration"],
        [params.repeat?.toString(), "REPEAT", "--repeat"],
        [params.gap_ms?.toString(), "GAP_MS", "--gap"],
        [params.step?.toString(), "PITCH_STEP_SEMITONES", "--step"],
        [params.target_rms?.toString(), "TARGET_RMS", "--rms"],
      ];
      for (const [value, key, flag] of map) {
        if (value === undefined) continue;
        if (params.save) sets.push([key, value]);
        else argv.push(flag, value);
      }
      if (params.out) argv.push("--out", params.out);
      if (params.config) argv.push("--config", params.config);
      const savedText = sets.length ? `Saved to ${PALETTE}:\n${(await applySets(sets)).join("\n")}` : "";
      const result = await render(argv);
      const text = [savedText, result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
      return {
        content: [{ type: "text" as const, text: text || `engine exited ${result.code}` }],
        details: { exitCode: result.code, argv },
      };
    },
  });
}

type Parsed =
  | { kind: "help" }
  | { kind: "show" }
  | { kind: "error"; message: string }
  | { kind: "render"; argv: string[]; sets: [string, string][]; noRender: boolean; noSave: boolean };

function parseArgs(raw: string): Parsed {
  const tokens = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const argv: string[] = [];
  const sets: [string, string][] = [];
  let noRender = false;
  let noSave = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--help" || token === "-h") return { kind: "help" };
    if (token === "--show") return { kind: "show" };
    if (token === "--no-render") {
      noRender = true;
      continue;
    }
    if (token === "--no-save") {
      noSave = true;
      continue;
    }
    if (token === "--set") {
      const pair = tokens[++i];
      const eq = pair?.indexOf("=") ?? -1;
      if (!pair || eq < 1) return { kind: "error", message: "--set needs KEY=VALUE, e.g. --set PITCH_KHZ=3.1" };
      const key = pair.slice(0, eq).toUpperCase();
      if (!(LEVERS as readonly string[]).includes(key)) {
        return { kind: "error", message: `unknown lever ${key}. Known: ${LEVERS.join(", ")}` };
      }
      sets.push([key, pair.slice(eq + 1)]);
      continue;
    }
    const [name, inline] = token.includes("=") ? [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)] : [token, undefined];
    if (name in FLAGS) {
      const value = inline ?? tokens[++i];
      if (value === undefined) return { kind: "error", message: `${name} needs a value` };
      argv.push(name, value);
      continue;
    }
    if (token.startsWith("--")) {
      return { kind: "error", message: `unknown flag ${token}. Try /tone --help` };
    }
    argv.push("--out", token); // a bare argument is the output path
  }
  return { kind: "render", argv, sets, noRender, noSave };
}

/** Rewrite KEY = value lines in place, keeping the trailing comment. */
async function applySets(sets: [string, string][]): Promise<string[]> {
  await mkdir(SOUNDS, { recursive: true });
  const original = await readFile(PALETTE, "utf8");
  let text = original;
  const done: string[] = [];
  for (const [key, value] of sets) {
    const line = new RegExp(`^${key}\\s*=.*$`, "m");
    if (line.test(text)) {
      const prev = text.match(line)?.[0] ?? "";
      // The trailing comment described the old value; keeping it would make the
      // palette lie about itself. The documented ranges live in the engine config.
      text = text.replace(line, `${key} = ${value}`);
      done.push(`${key}: ${prev.replace(/^[^=]+=\s*/, "").replace(/\s*#.*$/, "")} -> ${value}`);
    } else {
      text = `${text.trimEnd()}\n${key} = ${value}\n`;
      done.push(`${key}: (added) -> ${value}`);
    }
  }
  if (text !== original) {
    await copyFile(PALETTE, `${PALETTE}.bak`);
    await writeFile(PALETTE, text, "utf8");
  }
  return done;
}

/**
 * File a render that landed in the artifacts tree, with a description built from the
 * engine's own summary line. Duplicates are refused by the registry, so a re-render
 * of the same sound reports the existing row instead of adding one.
 */
async function file(stdout: string): Promise<string> {
  const rendered = parseSummary(stdout);
  if (!rendered) return "";
  if (!rendered.path.startsWith(ARTIFACTS + path.sep)) return ""; // an experiment, not an artifact
  const argv = [
    REGISTRY, "save", rendered.path,
    "--agent", AGENT,
    "--description", rendered.description,
    "--tags", "auto,tone",
  ];
  try {
    const { stdout: out } = await run(process.execPath, ["--experimental-strip-types", ...argv], { maxBuffer: 8 * 1024 * 1024 });
    const line = out.split("\n")[0]?.trim() ?? "";
    if (line.startsWith("= duplicate")) return `${line} — nothing new indexed`;
    return /^(saved|registered|updated):/.test(line) ? line : "";
  } catch (error) {
    const failed = error as { stderr?: string; message?: string };
    return `[FAIL] could not file the render: ${(failed.stderr || failed.message || "").trim()}`;
  }
}

/** Pull the numbers out of the engine's two-line receipt, and word them as a sentence. */
function parseSummary(stdout: string): { path: string; description: string } | null {
  const lines = stdout.trim().split("\n");
  const head = /^(.*?):\s*([\d.]+)s\s+pitch=([\d.]+) kHz \(([\d.]+) Hz\)\s+dur=([\d.]+)ms\s+repeat=(\d+)\s+gap=([\d.]+)ms\s+step=([-+][\d.]+)st/.exec(lines[0] ?? "");
  if (!head) return null;
  const [, file, total, khz, hz, dur, repeat, gap, step] = head;
  const rms = /rms=(\d+)/.exec(lines[1] ?? "")?.[1];
  const peak = /peak=\d+ \(([-\d.]+) dBFS\)/.exec(lines[1] ?? "")?.[1];
  const strikes = repeat === "1" ? "one ding" : `${repeat} dings`;
  const rising = Number(step) === 0 ? "" : `, rising ${step} semitones per strike`;
  const description = [
    `${strikes} at ${khz} kHz`,
    `${dur} ms each`,
    `${gap} ms gap`,
    `${total} s total`,
    rising.replace(/^, /, ""),
    rms ? `RMS ${rms}` : "",
    peak ? `peak ${peak} dBFS` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return { path: file, description: `${description} (engine: ${hz} Hz fundamental)` };
}

async function showPalette(): Promise<string> {
  const text = await readFile(PALETTE, "utf8");
  const numbered = text
    .split("\n")
    .map((line, i) => `${String(i + 1).padStart(3)}  ${line}`)
    .join("\n");
  return `${PALETTE}\n${numbered}`;
}

function say(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  if (!ctx.hasUI) process.stdout.write(`${text}\n`);
  pi.sendMessage({ customType: "audio-creator-tone", content: text, display: true }, { triggerTurn: false });
}

function fail(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  // Print mode is a script: the failure has to be visible on stderr and in $?.
  console.error(`[FAIL] ${text}`);
  if (!ctx.hasUI) process.exitCode = 1;
  pi.sendMessage(
    { customType: "audio-creator-tone", content: `[FAIL] ${text}`, display: true },
    { triggerTurn: false },
  );
}
