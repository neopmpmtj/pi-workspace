#!/usr/bin/env node
/**
 * plan.ts — the shell entry point to the plan store.
 *
 *   node --experimental-strip-types scripts/plan.ts list
 *   node --experimental-strip-types scripts/plan.ts append <id> "a step"
 *
 * The chat model uses this from bash; /plan runs the same verbs in-process.
 */
import { PlanError } from "../src/plans.ts";
import { runPlanCommand } from "../src/plan-commands.ts";

try {
  process.stdout.write(`${runPlanCommand(process.argv.slice(2))}\n`);
} catch (error) {
  const text = error instanceof PlanError ? error.message : `plan failed: ${(error as Error).message}`;
  process.stderr.write(`${text}\n`);
  process.exitCode = 1;
}
