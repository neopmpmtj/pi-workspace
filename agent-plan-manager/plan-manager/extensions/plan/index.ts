// /plan — the deterministic plan verbs, no model turn and no tokens.
//
// The store lives in ../plans/<id>/ (plan.json + PLAN.md + history.jsonl).
// This extension is a thin printer: every verb is implemented once in
// src/plan-commands.ts, which scripts/plan.ts also calls.
import { writeSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { PlanError } from "../../src/plans.ts";
import { PLAN_HELP, runPlanCommand } from "../../src/plan-commands.ts";
import { recordCommandIfUnsaved } from "../../src/session-command.ts";

const DESCRIPTION =
  "Plans: /plan new <title> · list [--all] · show <id> · append <id> <step> · done|doing|todo <id> <n> · note <id> <text> · pause <id> [why] · resume <id> · close <id> [summary]";

export default function registerPlan(pi: ExtensionAPI): void {
  pi.registerCommand("plan", {
    description: DESCRIPTION,
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const command = args.trim() === "" ? "/plan" : `/plan ${args.trim()}`;
      let text: string;
      try {
        text = runPlanCommand(args.trim() === "" ? [] : args.trim().split(/\s+/));
      } catch (error) {
        text = error instanceof PlanError ? error.message : `plan failed: ${(error as Error).message}`;
        if (error instanceof PlanError) text += `\n\n${PLAN_HELP}`;
      }
      showText(pi, ctx, "plan-manager-plan", text, command);
    },
  });
}

function showText(pi: ExtensionAPI, ctx: ExtensionCommandContext, customType: string, text: string, command: string): void {
  if (!ctx.hasUI) toStdout(text);
  recordCommandIfUnsaved(ctx.sessionManager, command);
  pi.sendMessage({ customType, content: text, display: true }, { triggerTurn: false });
}

/** Pi patches console in print mode, so the answer goes to fd 1 directly. */
function toStdout(text: string): void {
  writeSync(1, `${text}\n`);
}
