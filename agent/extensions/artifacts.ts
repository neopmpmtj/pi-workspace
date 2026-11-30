// /save-artifact and /artifacts — file a produced file and index it.
//
// The registry itself lives in agent/scripts/artifacts.ts (one implementation, used
// by every agent that can file artifacts). This extension only parses arguments,
// shells out to it, and relays the receipt: no model turn, no tokens.
//
//   /save-artifact <file> --description "one sentence" [--kind K] [--tags a,b] [--agent A] [--copy]
//   /artifacts [--agent A] [--kind K] [--search TEXT] [--limit N] | --agents | --json
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
const CLI = path.join(import.meta.dirname, "..", "scripts", "artifacts.ts");
const NODE = process.env.PI_NODE_BIN ? path.join(process.env.PI_NODE_BIN, "node") : process.execPath;

const SAVE_HELP = `File a produced file into the artifacts tree and index it.

/save-artifact <file> --description "one sentence"   move it in and register it
  --kind tones-and-sounds|images|videos|documents|other   (inferred from the extension by default)
  --agent <name>     owner folder (default: cos here, the sibling's own name there)
  --tags a,b         free-form tags for searching
  --copy             keep the original where it is
  --description TEXT required: what the file is, in one sentence

Root: ~/.pi/artifacts/<agent>/<kind>/<file>, indexes in <agent>/index.sqlite and
~/.pi/artifacts/index.sqlite. A file already inside the tree is registered, not moved.
The same content filed twice in one agent is refused as a duplicate.`;

const LIST_HELP = `Query the artifacts index (every agent, newest first).

/artifacts                    the last 20 artifacts
/artifacts --search bell      text search over description, filename, tags and probe
  --agent <name>  --kind <kind>  --limit <n>  --json
/artifacts --agents           one line per agent: file count, size, last write`;

export default function registerArtifacts(pi: ExtensionAPI): void {
  pi.registerCommand("save-artifact", {
    description: 'File a produced file into ~/.pi/artifacts and index it: /save-artifact <file> --description "one sentence"',
    handler: async (args, ctx) => {
      if (!args.trim() || args.trim() === "--help" || args.trim() === "-h") return say(pi, ctx, SAVE_HELP);
      const parsed = parseSave(args);
      if ("error" in parsed) return fail(pi, ctx, parsed.error);
      const result = await call(["save", ...parsed.argv]);
      if (result.code !== 0) return fail(pi, ctx, reason(result));
      say(pi, ctx, result.stdout.trim());
    },
  });

  pi.registerCommand("artifacts", {
    description: "Query the artifacts index: /artifacts --search bell · --agents · --kind images · --limit 5",
    handler: async (args, ctx) => {
      if (args.trim() === "--help" || args.trim() === "-h") return say(pi, ctx, LIST_HELP);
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
      "Move a produced file into ~/.pi/artifacts/<agent>/<kind>/ and record it in the SQLite index with a description. Use whenever the user says save this, keep this, or file this. A file already inside the tree is only registered.",
    parameters: Type.Object({
      file: Type.String({ description: "Absolute path of the file to file" }),
      description: Type.String({ description: "One sentence: what this file is, its key parameters" }),
      kind: Type.Optional(Type.String({ description: "tones-and-sounds, images, videos, documents, other; inferred when omitted" })),
      tags: Type.Optional(Type.String({ description: "Comma-separated tags for searching" })),
      copy: Type.Optional(Type.Boolean({ description: "Keep the original in place instead of moving it" })),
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

  pi.registerTool({
    name: "find_artifacts",
    label: "Find artifacts",
    description:
      "Search the artifacts index instead of reading documentation: returns id, date, agent, kind, path, description and probe for matching files. Use before regenerating something that may already exist.",
    parameters: Type.Object({
      search: Type.Optional(Type.String({ description: "Text over description, filename, tags and probe" })),
      agent: Type.Optional(Type.String({ description: "Only this agent's artifacts" })),
      kind: Type.Optional(Type.String({ description: "Only this kind" })),
      limit: Type.Optional(Type.Number({ description: "Max rows, default 20" })),
    }),
    async execute(_id, params) {
      const argv = ["list", "--json"];
      if (params.search) argv.push("--search", params.search);
      if (params.agent) argv.push("--agent", params.agent);
      if (params.kind) argv.push("--kind", params.kind);
      if (params.limit) argv.push("--limit", String(params.limit));
      const result = await call(argv);
      return {
        content: [{ type: "text" as const, text: (result.code === 0 ? result.stdout : result.stderr).trim() || "[]" }],
        details: { exitCode: result.code },
      };
    },
  });
}

type Parsed = { argv: string[] } | { error: string };

/** Split "/save-artifact <file> --description ..." into a file and its flags. */
function parseSave(raw: string): Parsed {
  const tokens = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, "")) ?? [];
  if (!tokens.length) return { error: "save-artifact needs a file path" };
  const described = tokens.indexOf("--description");
  if (described === -1 || !tokens[described + 1]) return { error: '--description "one sentence" is required' };
  const argFor = (flag: string): string | undefined => {
    const i = tokens.indexOf(flag);
    return i === -1 ? undefined : tokens[i + 1];
  };
  const file = tokens.find((token, i) => !token.startsWith("--") && (i === 0 || !tokens[i - 1].startsWith("--") || ["--copy", "--json"].includes(tokens[i - 1])));
  const argv = [file ?? "", "--description", argFor("--description")!];
  for (const flag of ["--kind", "--agent", "--tags"] as const) {
    const value = argFor(flag);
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
  pi.sendMessage({ customType: "artifacts", content: text, display: true }, { triggerTurn: false });
}

function fail(pi: ExtensionAPI, ctx: ExtensionCommandContext, text: string): void {
  console.error(`[FAIL] ${text}`);
  if (!ctx.hasUI) process.exitCode = 1;
  pi.sendMessage({ customType: "artifacts", content: `[FAIL] ${text}`, display: true }, { triggerTurn: false });
}
