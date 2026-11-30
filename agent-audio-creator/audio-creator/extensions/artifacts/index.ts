// /save-artifact and /artifacts for audio-creator.
//
// Glue only: every rule (kinds, move-vs-register, duplicate detection, indexes) lives
// in the shared registry CLI, ~/.pi/agent/scripts/artifacts.ts. This file parses the
// arguments, shells out, and relays the receipt — no model turn, no tokens.
//
//   /save-artifact <file> --description "one sentence" [--kind K] [--tags a,b] [--copy]
//   /artifacts [--search TEXT] [--kind K] [--limit N] | --agents
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
const CLI = `${process.env.HOME ?? ""}/.pi/agent/scripts/artifacts.ts`;
const NODE = process.env.PI_NODE_BIN ? `${process.env.PI_NODE_BIN}/node` : process.execPath;

const HELP = `File a rendered file into the artifacts tree and index it.

/save-artifact <file> --description "one sentence" [--kind tones-and-sounds] [--tags bell,ding] [--copy]
/artifacts [--search bell] [--kind images] [--limit 5] [--agents]

A file already inside ~/.pi/artifacts is registered, not moved. The same content filed
twice for this agent is refused as a duplicate.`;

export default function registerArtifacts(pi: ExtensionAPI): void {
  pi.registerCommand("save-artifact", {
    description: 'File a rendered file into ~/.pi/artifacts and index it: /save-artifact <file> --description "one sentence"',
    handler: async (args, ctx) => {
      if (!args.trim() || args.trim() === "--help") return say(pi, ctx, HELP);
      const parsed = parseSave(args);
      if ("error" in parsed) return fail(pi, ctx, parsed.error);
      const result = await call(["save", ...parsed.argv]);
      if (result.code !== 0) return fail(pi, ctx, reason(result));
      say(pi, ctx, result.stdout.trim());
    },
  });

  pi.registerCommand("artifacts", {
    description: "Query the artifacts index: /artifacts --search bell · --agents · --kind tones-and-sounds",
    handler: async (args, ctx) => {
      const argv = args.includes("--agents") ? ["agents"] : ["list", ...args.trim().split(/\s+/).filter(Boolean)];
      const result = await call(argv);
      if (result.code !== 0) return fail(pi, ctx, reason(result));
      say(pi, ctx, result.stdout.trim() || "no artifacts yet");
    },
  });

  pi.registerTool({
    name: "save_artifact",
    label: "Save artifact",
    description:
      "File a rendered sound or other produced file into ~/.pi/artifacts and index it with a description. Use whenever the user says save this, keep this, or file this.",
    parameters: Type.Object({
      file: Type.String({ description: "Absolute path of the file" }),
      description: Type.String({ description: "One sentence: what it is, with the key parameters" }),
      kind: Type.Optional(Type.String({ description: "tones-and-sounds, images, videos, documents, other" })),
      tags: Type.Optional(Type.String({ description: "Comma-separated tags" })),
      copy: Type.Optional(Type.Boolean({ description: "Keep the original in place" })),
    }),
    async execute(_id, params) {
      const argv = ["save", params.file, "--description", params.description];
      if (params.kind) argv.push("--kind", params.kind);
      if (params.tags) argv.push("--tags", params.tags);
      if (params.copy) argv.push("--copy");
      const result = await call(argv);
      return {
        content: [{ type: "text" as const, text: (result.code === 0 ? result.stdout : result.stderr).trim() }],
        details: { exitCode: result.code },
      };
    },
  });
}

function parseSave(raw: string): { argv: string[] } | { error: string } {
  const tokens = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, "")) ?? [];
  const at = (flag: string): string | undefined => {
    const i = tokens.indexOf(flag);
    return i === -1 ? undefined : tokens[i + 1];
  };
  const description = at("--description");
  if (!description) return { error: '--description "one sentence" is required' };
  const file = tokens.find((token, i) => !token.startsWith("--") && (i === 0 || !tokens[i - 1].startsWith("--") || tokens[i - 1] === "--copy"));
  if (!file) return { error: "save-artifact needs a file path" };
  const argv = [file, "--description", description];
  for (const flag of ["--kind", "--tags"] as const) {
    const value = at(flag);
    if (value) argv.push(flag, value);
  }
  if (tokens.includes("--copy")) argv.push("--copy");
  return { argv };
}

function call(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return run(NODE, ["--experimental-strip-types", CLI, ...argv], { maxBuffer: 8 * 1024 * 1024 }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code?: number; stdout?: string; stderr?: string; message?: string }) => ({
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr || error.message || "artifacts cli failed",
    }),
  );
}

/** The CLI prefixes its own "[FAIL]"; never print it twice. */
function reason(result: { code: number; stderr: string }): string {
  return result.stderr.trim().replace(/^\[FAIL\]\s*/, "") || `exit ${result.code}`;
}

function say(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  if (!ctx.hasUI) process.stdout.write(`${text}\n`);
  pi.sendMessage({ customType: "audio-creator-artifacts", content: text, display: true }, { triggerTurn: false });
}

function fail(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  console.error(`[FAIL] ${text}`);
  if (!ctx.hasUI) process.exitCode = 1;
  pi.sendMessage({ customType: "audio-creator-artifacts", content: `[FAIL] ${text}`, display: true }, { triggerTurn: false });
}
