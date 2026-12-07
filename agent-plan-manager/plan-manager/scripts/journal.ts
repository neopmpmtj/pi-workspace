#!/usr/bin/env node
/**
 * journal.ts — the shell entry point to the work journal.
 *
 *   node --experimental-strip-types scripts/journal.ts add "started the truck"
 *   node --experimental-strip-types scripts/journal.ts in
 *   node --experimental-strip-types scripts/journal.ts today
 *
 * Same verbs as /journal; the chat model uses this from bash when a script needs
 * one entry without a model turn.
 */
import { JournalError } from "../src/journal.ts";
import { runJournalCommand } from "../src/journal-commands.ts";

try {
  process.stdout.write(`${runJournalCommand(process.argv.slice(2))}\n`);
} catch (error) {
  const text = error instanceof JournalError ? error.message : `journal failed: ${(error as Error).message}`;
  process.stderr.write(`${text}\n`);
  process.exitCode = 1;
}
