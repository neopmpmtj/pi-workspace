// The selected prompt-build mode becomes one section of the system prompt.
// Option names live in control/prompt-build-options.ts so COS and the control plane share one list.
// The source of truth is ~/.pi/prompt_build_config.py (see prompt-build-file.ts).
import {
  promptBuildOptions,
  type PromptBuildOption,
} from "../../control/prompt-build-options.ts";
import type { PromptBuildFile } from "./prompt-build-file.ts";

export { promptBuildOptions, type PromptBuildOption };

/** What an enabled promptBuild section contributes to the system prompt. */
export interface PromptBuild {
  /** Text for sections.prompt_build. Null when nothing is selected or the mode has nothing to say. */
  section: string | null;
  /** Set when the section is on but the selection is unusable. */
  conflict: string | null;
  /** The `recall` slice: exchanges of the previous session to keep in context. Null when off. */
  recall: PromptRecall | null;
}

/**
 * promptBuild.recall — a separate switch, not a sixth mode, so it can stay on while any
 * single mode is on. `enabled: true` is required; `last-n-interactions` is how many me->you
 * exchanges of the previous session are rendered (default 3); `maxChars` is a soft cap on
 * the rendered block (0 or missing = no cap).
 */
export interface PromptRecall {
  /** The parsed `last-n-interactions` count. */
  interactions: number;
  maxChars: number;
}

/** How many exchanges recall shows when the config omits the number. */
const DEFAULT_RECALL_INTERACTIONS = 3;

/** The config key this slice reads. One name, one place. */
export const RECALL_COUNT_KEY = "last-n-interactions";

/** The recall slice, or null when it is not enabled with a positive count. */
export function promptRecallFromSection(record: Record<string, unknown> | null): PromptRecall | null {
  const body = record;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (body.enabled !== true) return null;
  const interactions = positiveInteger(body[RECALL_COUNT_KEY], DEFAULT_RECALL_INTERACTIONS);
  if (interactions < 1) return null;
  return { interactions, maxChars: positiveInteger(body.maxChars, 0) };
}

/** A positive integer, the fallback when the value is absent, or 0 when it is not a number. */
function positiveInteger(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  const number = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.floor(number));
}

/**
 * Section text, or a conflict, for the data read out of prompt_build_config.py.
 * `ENABLED` false means no section and no conflict. A selection that is empty or not in
 * `MODES` is a conflict — there is no silent fallback to another mode. A mode whose prompt
 * is blank and whose config is empty contributes no section but is not a conflict.
 * The config object is appended only when it has fields, so a plain prompt stays plain.
 */
export function promptBuildFromFile(file: PromptBuildFile): PromptBuild {
  const recall = promptRecallFromSection(file.recall);
  if (!file.enabled) return { section: null, conflict: null, recall };

  const known = Object.keys(file.modes);
  const selected = file.selected.trim();
  if (selected.length === 0) {
    return { section: null, conflict: `promptBuild: no mode selected — set SELECTED in prompt_build_config.py (${known.join(", ")})`, recall };
  }
  const mode = file.modes[selected];
  if (!mode) {
    return { section: null, conflict: `promptBuild: SELECTED "${selected}" is not in MODES (${known.join(", ")})`, recall };
  }
  const prompt = mode.prompt.trim();
  const config = mode.config;
  if (prompt.length === 0 && Object.keys(config).length === 0) return { section: null, conflict: null, recall };
  const body = Object.keys(config).length > 0 ? `${prompt}\n${JSON.stringify(config, null, 2)}` : prompt;
  return { section: `${selected}\n${body}`.trimEnd(), conflict: null, recall };
}

/** The named options the control plane may show: the module's modes plus the known names. */
export function promptBuildModeNames(file: PromptBuildFile | null): string[] {
  const names = new Set<string>(promptBuildOptions);
  for (const name of Object.keys(file?.modes ?? {})) names.add(name);
  return [...names];
}
