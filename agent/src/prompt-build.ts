// The selected prompt-build option becomes one section of the system prompt.
// Option names live in control/prompt-build-options.ts so COS and the control plane share one list.
import {
  promptBuildOptions,
  type PromptBuildOption,
} from "../../control/prompt-build-options.ts";

export { promptBuildOptions, type PromptBuildOption };

/** What an enabled promptBuild section contributes to the system prompt. */
export interface PromptBuild {
  /** Text for sections.prompt_build. Null when the selected option has nothing to say. */
  section: string | null;
  /** Set when the section is on and the number of enabled options is not one. */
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

/** The config key this slice reads. One name, one place. */
export const RECALL_COUNT_KEY = "last-n-interactions";

/** How many exchanges recall shows when the config omits the number. */
const DEFAULT_RECALL_INTERACTIONS = 3;

/** The recall slice, or null when it is not enabled with a positive count. */
export function promptRecallFromSection(record: Record<string, unknown>): PromptRecall | null {
  const raw = record.recall;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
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
 * Section text, or a conflict, for a section that is already enabled.
 * Zero enabled options and more than one enabled option are both conflicts.
 * Only boolean true counts as enabled.
 * A prompt that is not a string is absent. A config that is not an object is {}.
 * A blank prompt together with {} contributes no section.
 */
export function promptBuildFromSection(record: Record<string, unknown>): PromptBuild {
  const recall = promptRecallFromSection(record);
  const enabled = promptBuildOptions.filter((name) => optionEnabled(record[name]));
  if (enabled.length !== 1) return { section: null, conflict: promptBuildConflict(enabled), recall };
  const name = enabled[0];
  const prompt = optionPrompt(record[name]);
  const config = optionConfig(record[name]);
  if (prompt.length === 0 && Object.keys(config).length === 0) return { section: null, conflict: null, recall };
  return { section: renderPromptBuild(name, prompt, config), conflict: null, recall };
}

function promptBuildConflict(enabled: readonly string[]): string {
  if (enabled.length === 0) return "promptBuild: enabled but no option is enabled";
  return `promptBuild: ${enabled.join(" and ")} are both enabled`;
}

function optionEnabled(entry: unknown): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  return (entry as Record<string, unknown>).enabled === true;
}

function optionPrompt(entry: unknown): string {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "";
  const prompt = (entry as Record<string, unknown>).prompt;
  if (typeof prompt !== "string") return "";
  return prompt.trim();
}

function optionConfig(entry: unknown): Record<string, unknown> {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
  const config = (entry as Record<string, unknown>).config;
  if (!config || typeof config !== "object" || Array.isArray(config)) return {};
  return config as Record<string, unknown>;
}

function renderPromptBuild(name: string, prompt: string, config: Record<string, unknown>): string {
  return `${name}\n${prompt}\n${JSON.stringify(config, null, 2)}`;
}
