// /plan — the deterministic plan verbs, no model turn and no tokens.
//
// The store is ./plans/plans.sqlite (working truth) plus ./plans/journal.jsonl
// (durable, append-only). Both are machine-local. Every verb is implemented once
// in src/plan-commands.ts, which scripts/plan.ts also calls.
import { writeSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { PlanError, replayJournal, storeBlock } from "../../src/plans.ts";
import { PLAN_HELP, runPlanCommand } from "../../src/plan-commands.ts";
import { JOURNAL_HELP, runJournalCommand } from "../../src/journal-commands.ts";
import { JournalError, journalBlock } from "../../src/journal.ts";
import { recordCommandIfUnsaved } from "../../src/session-command.ts";

const DESCRIPTION =
  "Plans: /plan new <title> · list [--all] · show <id> · append <id> <step> · done|doing|todo <id> <n> · note <id> <text> · pause <id> [why] · resume <id> · close <id> [summary] · stats [<id>] [--all]";

const JOURNAL_DESCRIPTION =
  "Work journal: /journal add <text> · in [note] · out [note] · open · today · list [--all] [--since YYYY-MM-DD]";

export default function registerPlan(pi: ExtensionAPI): void {
  pi.on("session_start", async () => {
    try {
      replayJournal();
    } catch (error) {
      // A journal problem must not stop the session; /plan will report it.
      process.stderr.write(`plan store: ${(error as Error).message}\n`);
    }
  });

  // A session starts with no memory. Hand it the open plans, every run, so
  // "what is open" and "carry on with X" need no first tool call.
  pi.on("before_agent_start", async (event) => {
    try {
      const block = storeBlock();
      if (block === null) delete event.systemPromptOptions.sections.plan_store;
      else event.systemPromptOptions.sections.plan_store = block;
    } catch (error) {
      // A broken store must not block the turn; the model can still run /plan.
      process.stderr.write(`plan store: ${(error as Error).message}\n`);
    }
    try {
      const journal = journalBlock();
      if (journal === null) delete event.systemPromptOptions.sections.journal_store;
      else event.systemPromptOptions.sections.journal_store = journal;
    } catch (error) {
      process.stderr.write(`journal store: ${(error as Error).message}\n`);
    }
  });

  pi.registerCommand("plan", {
    description: DESCRIPTION,
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const command = args.trim() === "" ? "/plan" : `/plan ${args.trim()}`;
      let text: string;
      try {
        text = runPlanCommand(args.trim() === "" ? [] : splitArgs(args.trim()));
      } catch (error) {
        text = error instanceof PlanError ? error.message : `plan failed: ${(error as Error).message}`;
        if (error instanceof PlanError) text += `\n\n${PLAN_HELP}`;
      }
      showText(pi, ctx, "plan-manager-plan", text, command);
    },
  });

  pi.registerCommand("journal", {
    description: JOURNAL_DESCRIPTION,
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const command = args.trim() === "" ? "/journal" : `/journal ${args.trim()}`;
      let text: string;
      try {
        text = runJournalCommand(args.trim() === "" ? [] : splitArgs(args.trim()));
      } catch (error) {
        text = error instanceof JournalError ? error.message : `journal failed: ${(error as Error).message}`;
        if (error instanceof JournalError) text += `\n\n${JOURNAL_HELP}`;
      }
      showText(pi, ctx, "plan-manager-journal", text, command);
    },
  });
}

/** Quote-aware enough for a one-line command: "two words" stays one argument. */
function splitArgs(line: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current !== "") {
        parts.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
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
