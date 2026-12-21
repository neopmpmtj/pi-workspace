// Reads and writes the project control plane. A rejected value throws SettingsError
// before any file is replaced.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AGENTS, PI_ROOT, THINKING_LEVELS, agentById, agentDir, agentModelFile, agentThinkingKey, type AgentSpec } from "./agents.ts";
import { inputPhraseOptions } from "./input-phrase-options.ts";
import { promptBuildOptions } from "./prompt-build-options.ts";
import { readPromptBuildFile, rewriteSelection, forgetPromptBuildFile, type PromptBuildFile } from "../agent/src/prompt-build-file.ts";
import { promptBuildModeNames } from "../agent/src/prompt-build.ts";

export class SettingsError extends Error {}

export interface FieldView {
  key: string;
  type: "boolean" | "number" | "string" | "mode" | "answer" | "writer";
  value: boolean | number | string;
}

export interface GateView {
  name: string;
  fields: FieldView[];
}

export interface PhraseOptionView {
  name: string;
  enabled: boolean;
  allowBlank: boolean;
  phrase: string;
}

export interface InputPhraseView {
  enabled: boolean;
  append1: string;
  options: PhraseOptionView[];
}

export interface PromptBuildOptionView {
  name: string;
  enabled: boolean;
  prompt: string;
  config: string;
}

export interface PromptBuildView {
  enabled: boolean;
  options: PromptBuildOptionView[];
  /** True: prompt/config text lives in prompt_build_config.py and this view cannot change it. */
  readOnly: boolean;
  /** The machine-owned SELECTED line, "" when none. */
  selected: string | null;
}

/** A store file that could not be read, and why. The rest of the plane is still returned. */
export interface PlaneProblem {
  /** The file's base name, or `agent.<id>` for an agent's settings. */
  file: string;
  message: string;
}

export interface ExtensionView {
  path: string;
  enabled: boolean;
}

export interface PackageView {
  kind: "name" | "source";
  value: string;
  extensions: ExtensionView[];
}

export interface AgentSettingsView {
  id: string;
  name: string;
  port: number | null;
  modelSource: "default-model" | "settings";
  provider: string;
  model: string;
  thinking: string;
  tools: string[];
  enabledModels: string[] | null;
  extensions: ExtensionView[] | null;
  packages: PackageView[] | null;
  /** False when settings.json or default-model.json could not be read; the view is then empty. */
  readable: boolean;
  error: string | null;
}

export interface ControlPlane {
  gates: GateView[];
  /** Null when input-phrase-config.json could not be read; see problems. */
  inputPhrase: InputPhraseView | null;
  /** Null when prompt_build_config.py could not be read; see problems. */
  promptBuild: PromptBuildView | null;
  agents: AgentSettingsView[];
  /** Every file that was skipped, in a stable order. Empty on a healthy tree. */
  problems: PlaneProblem[];
  /** Human notes about files this call created from a sample, e.g. "config.json was missing — seeded from config.sample.json". */
  seeded: string[];
}

const OPTION_NAMES = inputPhraseOptions;
const PROMPT_BUILD_OPTIONS = promptBuildOptions;

export async function readControlPlane(root = PI_ROOT): Promise<ControlPlane> {
  const problems: PlaneProblem[] = [];
  const seeded: string[] = [];
  const note = (message: string) => { seeded.push(message); };

  // One unreadable file must not take the whole plane down: each section is read on its own
  // and a failure becomes a problem plus an empty section, so `pi-config list` still shows
  // every file it *can* read. Writes stay strict — they need the file they are about to edit.
  const readSection = async <T>(file: string, work: (note: (message: string) => void) => Promise<T>, empty: T): Promise<T> => {
    const result = await attempt(file, () => work(note));
    if (result.ok) return result.value;
    problems.push(result.problem);
    return empty;
  };

  const gates = await readSection("config.json", async (tellNote) => {
    const config = await readObject(path.join(root, "config.json"), tellNote);
    return Object.keys(config).map((name) => gateView(name, config[name]));
  }, [] as GateView[]);

  const inputPhrase = await readSection("input-phrase-config.json", async (tellNote) => {
    const modes = await readObject(path.join(root, "input-phrase-config.json"), tellNote);
    return inputPhraseView(modes.inputPhrase);
  }, null);

  const promptBuild = await readSection("prompt_build_config.py", async (tellNote) => {
    const file = path.join(root, "prompt_build_config.py");
    await seedPythonModule(file, tellNote);
    const read = await readPromptBuildFile(file);
    if (!read.ok) throw new SettingsError(read.error);
    return promptBuildView(read.file);
  }, null);

  // Agents in parallel, problems collected in roster order so the report is stable.
  const agents = await Promise.all(AGENTS.map((agent) => attempt(`agent.${agent.id}`, () => readAgent(root, agent))));
  const views = agents.map((result, index) => {
    if (result.ok) return result.value;
    problems.push(result.problem);
    return unreadableAgent(AGENTS[index], result.problem);
  });

  return { gates, inputPhrase, promptBuild, agents: views, problems, seeded };
}

/** The problem recorded for one of the plane's files, if it was skipped. */
export function planeProblem(plane: ControlPlane, file: string): PlaneProblem | undefined {
  return plane.problems.find((problem) => problem.file === file);
}

interface AttemptOk<T> {
  ok: true;
  value: T;
}

interface AttemptFailed {
  ok: false;
  problem: PlaneProblem;
}

/** Runs one read, turning any failure into a problem. The caller decides where to report it. */
async function attempt<T>(file: string, work: () => Promise<T>): Promise<AttemptOk<T> | AttemptFailed> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, problem: { file, message: messageOf(error) } };
  }
}

function messageOf(error: unknown): string {
  if (error instanceof SettingsError) return error.message;
  if (error instanceof Error) return error.message;
  return "unreadable.";
}

/** An agent whose settings could not be read: listed, marked, never editable. */
function unreadableAgent(agent: AgentSpec, problem: PlaneProblem): AgentSettingsView {
  return {
    id: agent.id,
    name: agent.name,
    port: agent.port,
    modelSource: "settings",
    provider: "",
    model: "",
    thinking: "",
    tools: [],
    enabledModels: null,
    extensions: null,
    packages: null,
    readable: false,
    error: problem.message,
  };
}

export async function writeGate(name: string, incoming: unknown, root = PI_ROOT): Promise<GateView> {
  const file = path.join(root, "config.json");
  const config = await readObject(file);
  const section = config[name];
  if (!section || typeof section !== "object" || Array.isArray(section)) {
    throw new SettingsError(`No gate named ${name}.`);
  }
  const record = section as Record<string, unknown>;
  const fields = fieldMap(incoming);
  const next: Record<string, unknown> = { ...record };
  for (const [key, value] of Object.entries(fields)) {
    if (name === "reminderNode" && key === "writer") {
      next.writer = writerOf(value);
      continue;
    }
    if (!(key in record)) throw new SettingsError(`${name}.${key} is not a field of this gate.`);
    next[key] = coerceLike(key, record[key], value, name);
  }
  if (name === "reminderNode") {
    if (next.writer !== "tasks" && next.writer !== "off") {
      next.writer = writerFromRecord(record);
    }
    delete next.writes;
  }
  config[name] = next;
  await writeObject(file, config);
  return gateView(name, next);
}

export async function writeInputPhrase(incoming: unknown, root = PI_ROOT): Promise<InputPhraseView> {
  const file = path.join(root, "input-phrase-config.json");
  const modes = await readObject(file);
  const current = modes.inputPhrase;
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    throw new SettingsError("inputPhrase is missing.");
  }
  const body = objectOf(incoming, "inputPhrase");
  const enabled = boolOf(body.enabled, "inputPhrase.enabled");
  const append1 = stringOf(body.append1, "inputPhrase.append1", true);
  const options = optionsOf(body.options);
  const on = options.filter((option) => option.enabled);
  if (enabled && on.length !== 1) {
    throw new SettingsError("inputPhrase is on, so exactly one option must be on.");
  }
  const record: Record<string, unknown> = { ...(current as Record<string, unknown>), enabled, append1 };
  for (const option of options) {
    const previous = record[option.name];
    const base = previous && typeof previous === "object" && !Array.isArray(previous)
      ? { ...(previous as Record<string, unknown>) }
      : {};
    record[option.name] = { ...base, enabled: option.enabled, allowBlank: option.allowBlank, phrase: option.phrase };
  }
  modes.inputPhrase = record;
  await writeObject(file, modes);
  return inputPhraseView(record);
}

/**
 * Writes only the two machine-owned lines (`ENABLED`, `SELECTED`) of prompt_build_config.py.
 * Prompt and config text belong to the file: a body that changes either is refused with a
 * pointer, because rewriting them would delete the comments and helpers the file exists for.
 */
export async function writePromptBuild(incoming: unknown, root = PI_ROOT): Promise<PromptBuildView> {
  const file = path.join(root, "prompt_build_config.py");
  let text: string;
  try {
    text = await readText(file);
  } catch (error) {
    if (error instanceof SettingsError) throw error;
    throw new SettingsError("Cannot read prompt_build_config.py.");
  }
  const read = await readPromptBuildFile(file);
  if (!read.ok) throw new SettingsError(read.error);

  const body = objectOf(incoming, "promptBuild");
  const enabled = boolOf(body.enabled, "promptBuild.enabled");
  const options = promptBuildOptionsOf(body.options);
  const on = options.filter((option) => option.enabled);
  if (on.length > 1) throw new SettingsError("promptBuild selects exactly one mode; turn the others off.");

  for (const option of options) {
    const mode = read.file.modes[option.name];
    const prompt = mode?.prompt ?? "";
    const config = mode?.config ?? {};
    if (option.prompt !== prompt) {
      throw new SettingsError(`promptBuild.${option.name}.prompt is hand-edited: change it in ~/.pi/prompt_build_config.py.`);
    }
    if (configObjectOf(option.config, `${option.name}.config`) !== undefined) {
      const incomingConfig = JSON.parse(option.config) as Record<string, unknown>;
      if (JSON.stringify(incomingConfig) !== JSON.stringify(config)) {
        throw new SettingsError(`promptBuild.${option.name}.config is hand-edited: change it in ~/.pi/prompt_build_config.py.`);
      }
    }
  }

  const selected = on.length === 1 ? on[0].name : "";
  const next = rewriteSelection(text, { enabled, selected: on.length === 1 ? selected : undefined });
  await writeModule(file, next);
  forgetPromptBuildFile(file);
  const after = await readPromptBuildFile(file);
  if (!after.ok) throw new SettingsError(`prompt_build_config.py no longer runs: ${after.error}`);
  return promptBuildView(after.file);
}

export async function writeAgentSettings(id: string, incoming: unknown, root = PI_ROOT): Promise<AgentSettingsView> {
  const agent = agentById(id);
  if (!agent) throw new SettingsError(`No agent named ${id}.`);
  const home = agentDir(root, agent);
  const settingsFile = path.join(home, "settings.json");
  const settings = await readObject(settingsFile);
  const body = objectOf(incoming, id);
  const provider = tokenOf(body.provider, `${id}.provider`);
  const model = tokenOf(body.model, `${id}.model`);
  const thinking = thinkingOf(body.thinking);
  const tools = listOf(body.tools, `${id}.tools`);
  const enabledModels = nullableList(body.enabledModels, `${id}.enabledModels`);
  const extensions = nullableExtensions(body.extensions, `${id}.extensions`);
  const packages = nullablePackages(body.packages, `${id}.packages`);

  const modelFile = path.join(home, agentModelFile(agent));
  const thinkingKey = agentThinkingKey(agent);
  const hasDefaultModel = await exists(modelFile);
  if (hasDefaultModel) {
    const current = await readObject(modelFile);
    await writeObject(modelFile, {
      ...current,
      provider,
      model,
      [thinkingKey]: thinking,
      updatedAt: new Date().toISOString(),
    });
  } else {
    settings.defaultProvider = provider;
    settings.defaultModel = model;
    settings.defaultThinkingLevel = thinking;
  }
  settings.defaultTools = tools;
  if (enabledModels !== null) settings.enabledModels = enabledModels;
  if (extensions !== null) settings.extensions = extensions.map(extensionEntry);
  if (packages !== null) {
    const existing = Array.isArray(settings.packages) ? settings.packages : [];
    settings.packages = packages.map((item, index) => packageEntry(existing[index], item));
  }
  await writeObject(settingsFile, settings);
  return readAgent(root, agent);
}

async function readAgent(root: string, agent: AgentSpec): Promise<AgentSettingsView> {
  const home = agentDir(root, agent);
  const settings = await readObject(path.join(home, "settings.json"));
  const modelFile = path.join(home, agentModelFile(agent));
  const saved = await exists(modelFile) ? await readObject(modelFile) : null;
  const source = saved ?? settings;
  const providerKey = saved ? "provider" : "defaultProvider";
  const modelKey = saved ? "model" : "defaultModel";
  const thinkingKey = saved ? agentThinkingKey(agent) : "defaultThinkingLevel";
  return {
    id: agent.id,
    name: agent.name,
    port: agent.port,
    modelSource: saved ? "default-model" : "settings",
    provider: typeof source[providerKey] === "string" ? source[providerKey] : "",
    model: typeof source[modelKey] === "string" ? source[modelKey] : "",
    thinking: typeof source[thinkingKey] === "string" ? source[thinkingKey] : "",
    tools: stringList(settings.defaultTools),
    enabledModels: "enabledModels" in settings ? stringList(settings.enabledModels) : null,
    extensions: "extensions" in settings ? extensionList(settings.extensions) : null,
    packages: "packages" in settings ? packageList(settings.packages) : null,
    readable: true,
    error: null,
  };
}

function gateView(name: string, section: unknown): GateView {
  const record = objectOf(section, name);
  const body = name === "reminderNode" ? reminderNodeFields(record) : record;
  const fields = Object.entries(body).filter(([, value]) => isPrimitive(value)).map(([key, value]) => fieldView(key, value));
  return { name, fields };
}

function reminderNodeFields(record: Record<string, unknown>): Record<string, unknown> {
  const next = { ...record };
  delete next.writes;
  next.writer = writerFromRecord(record);
  return next;
}

function writerFromRecord(record: Record<string, unknown>): string {
  const named = record.writer;
  if (named === "tasks" || named === "off") return named;
  if (named === "store") return "tasks";   // retired 2026-12-21: Google Tasks is the one table
  if (typeof named === "string" && named.trim() !== "") return "off";
  if (record.writes === false) return "off";
  return "tasks";
}

function fieldView(key: string, value: unknown): FieldView {
  if (key === "mode") return { key, type: "mode", value: typeof value === "string" ? value : "" };
  if (key === "answer") return { key, type: "answer", value: typeof value === "string" ? value : "" };
  if (key === "writer") return { key, type: "writer", value: typeof value === "string" ? value : "" };
  if (typeof value === "boolean") return { key, type: "boolean", value };
  if (typeof value === "number") return { key, type: "number", value };
  return { key, type: "string", value: typeof value === "string" ? value : "" };
}

/** The view of the Python module: modes from MODES ∪ the known names, the selection from SELECTED. */
function promptBuildView(file: PromptBuildFile): PromptBuildView {
  const names = promptBuildModeNames(file);
  return {
    enabled: file.enabled,
    readOnly: true,
    selected: file.selected,
    options: names.map((name) => {
      const mode = file.modes[name];
      return {
        name,
        enabled: file.selected === name,
        prompt: mode?.prompt ?? "",
        config: JSON.stringify(mode?.config ?? {}, null, 2),
      };
    }),
  };
}

/** prompt_build_config.py from the tracked sample, when a fresh host has none yet. */
async function seedPythonModule(file: string, note?: (message: string) => void): Promise<void> {
  try {
    await readText(file);
    return;
  } catch (error) {
    if (error instanceof SettingsError || !isMissing(error)) throw new SettingsError(`Cannot read ${path.basename(file)}.`);
  }
  const sample = path.join(path.dirname(file), "prompt_build_config.sample.py");
  let text: string;
  try {
    text = await readText(sample);
  } catch {
    throw new SettingsError(`Cannot read ${path.basename(file)}.`);
  }
  await writeModule(file, text);
  note?.(`${path.basename(file)} was missing — seeded from ${path.basename(sample)}.`);
}

function promptBuildOptionsOf(value: unknown): PromptBuildOptionView[] {
  if (!Array.isArray(value)) throw new SettingsError("promptBuild options must be a list.");
  const byName = new Map<string, PromptBuildOptionView>();
  for (const item of value) {
    const body = objectOf(item, "option");
    const name = stringOf(body.name, "option.name", false);
    if (!PROMPT_BUILD_OPTIONS.includes(name as (typeof PROMPT_BUILD_OPTIONS)[number])) {
      throw new SettingsError(`Unknown option ${name}.`);
    }
    byName.set(name, {
      name,
      enabled: boolOf(body.enabled, `${name}.enabled`),
      prompt: textOf(body.prompt, `${name}.prompt`),
      config: textOf(body.config, `${name}.config`),
    });
  }
  if (byName.size !== PROMPT_BUILD_OPTIONS.length) {
    throw new SettingsError(`all of ${PROMPT_BUILD_OPTIONS.join(", ")} are required.`);
  }
  return PROMPT_BUILD_OPTIONS.map((name) => byName.get(name)!);
}

function configObjectOf(value: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new SettingsError(`${label} must be a JSON object.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SettingsError(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== "string") throw new SettingsError(`${label} must be a string.`);
  return value;
}

function inputPhraseView(section: unknown): InputPhraseView {
  const record = objectOf(section, "inputPhrase");
  return {
    enabled: record.enabled === true,
    append1: typeof record.append1 === "string" ? record.append1 : "",
    options: OPTION_NAMES.map((name) => {
      const option = record[name];
      const body = option && typeof option === "object" && !Array.isArray(option) ? option as Record<string, unknown> : {};
      return {
        name,
        enabled: body.enabled === true,
        allowBlank: body.allowBlank === true,
        phrase: typeof body.phrase === "string" ? body.phrase : "",
      };
    }),
  };
}

function coerceLike(key: string, current: unknown, value: unknown, gate: string): boolean | number | string {
  if (typeof current === "boolean") return boolOf(value, `${gate}.${key}`);
  if (typeof current === "number") {
    if (key === "words") return wordsOf(value);
    if (typeof value !== "number" || !Number.isFinite(value)) throw new SettingsError(`${gate}.${key} must be a number.`);
    return value;
  }
  if (key === "mode") return modeOf(value);
  if (key === "answer") return answerOf(value);
  if (key === "writer") return writerOf(value);
  if (typeof current === "string") return stringOf(value, `${gate}.${key}`, true);
  throw new SettingsError(`${gate}.${key} cannot be edited here.`);
}

function wordsOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new SettingsError("words must be an integer of 1 or more.");
  }
  return value;
}

function modeOf(value: unknown): string {
  if (value !== "route" && value !== "dry") throw new SettingsError("mode must be route or dry.");
  return value;
}

function answerOf(value: unknown): string {
  if (value !== "hook" && value !== "model") throw new SettingsError("answer must be hook or model.");
  return value;
}

function writerOf(value: unknown): string {
  if (value !== "tasks" && value !== "off") {
    throw new SettingsError("writer must be tasks or off.");
  }
  return value;
}

function optionsOf(value: unknown): PhraseOptionView[] {
  if (!Array.isArray(value)) throw new SettingsError("inputPhrase options must be a list.");
  const byName = new Map<string, PhraseOptionView>();
  for (const item of value) {
    const body = objectOf(item, "option");
    const name = stringOf(body.name, "option.name", false);
    if (!OPTION_NAMES.includes(name as (typeof OPTION_NAMES)[number])) {
      throw new SettingsError(`Unknown option ${name}.`);
    }
    byName.set(name, {
      name,
      enabled: boolOf(body.enabled, `${name}.enabled`),
      allowBlank: boolOf(body.allowBlank, `${name}.allowBlank`),
      phrase: stringOf(body.phrase, `${name}.phrase`, true),
    });
  }
  if (byName.size !== OPTION_NAMES.length) throw new SettingsError("normal and advanced are both required.");
  return OPTION_NAMES.map((name) => byName.get(name)!);
}

function thinkingOf(value: unknown): string {
  if (typeof value !== "string" || !THINKING_LEVELS.includes(value as (typeof THINKING_LEVELS)[number])) {
    throw new SettingsError(`thinking must be one of ${THINKING_LEVELS.join(", ")}.`);
  }
  return value;
}

function tokenOf(value: unknown, label: string): string {
  const text = stringOf(value, label, false);
  if (/\s/.test(text)) throw new SettingsError(`${label} cannot contain whitespace.`);
  return text;
}

function listOf(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new SettingsError(`${label} must be a list of strings.`);
  }
  return value.map((item) => tokenOf(item, label));
}

function nullableList(value: unknown, label: string): string[] | null {
  if (value === null) return null;
  return listOf(value, label);
}

function nullableExtensions(value: unknown, label: string): ExtensionView[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new SettingsError(`${label} must be a list.`);
  const seen = new Set<string>();
  return value.map((item) => {
    const body = objectOf(item, label);
    const extPath = extensionPath(body.path);
    if (seen.has(extPath)) throw new SettingsError(`${label} lists ${extPath} twice.`);
    seen.add(extPath);
    return { path: extPath, enabled: boolOf(body.enabled, `${label}.enabled`) };
  });
}

function nullablePackages(value: unknown, label: string): PackageView[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new SettingsError(`${label} must be a list.`);
  return value.map((item) => {
    const body = objectOf(item, label);
    const kind = body.kind === "source" ? "source" : body.kind === "name" ? "name" : null;
    if (!kind) throw new SettingsError(`${label} kind must be name or source.`);
    return {
      kind,
      value: tokenOf(body.value, `${label}.value`),
      extensions: kind === "source" ? nullableExtensions(body.extensions, `${label}.extensions`) ?? [] : [],
    };
  });
}

function extensionPath(value: unknown): string {
  const text = stringOf(value, "extension path", false).replace(/^[+-]/, "");
  if (text.startsWith("/") || text.split("/").includes("..")) {
    throw new SettingsError("extension path must stay inside the agent home.");
  }
  return text;
}

function extensionEntry(extension: ExtensionView): string {
  return `${extension.enabled ? "+" : "-"}${extension.path}`;
}

function packageEntry(previous: unknown, item: PackageView): string | Record<string, unknown> {
  if (item.kind === "name") return item.value;
  const base = previous && typeof previous === "object" && !Array.isArray(previous)
    ? { ...(previous as Record<string, unknown>) }
    : {};
  return { ...base, source: item.value, extensions: item.extensions.map(extensionEntry) };
}

function extensionList(value: unknown): ExtensionView[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map((entry) => {
    const enabled = !entry.startsWith("-") && !entry.startsWith("!");
    const extPath = entry.replace(/^[+\-!]/, "");
    return { path: extPath, enabled };
  });
}

function packageList(value: unknown): PackageView[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === "string") return { kind: "name", value: item, extensions: [] };
    const body = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
    return {
      kind: "source",
      value: typeof body.source === "string" ? body.source : "",
      extensions: extensionList(body.extensions),
    };
  });
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function fieldMap(value: unknown): Record<string, unknown> {
  const body = objectOf(value, "gate");
  if (!body.fields || typeof body.fields !== "object" || Array.isArray(body.fields)) {
    throw new SettingsError("gate fields must be an object.");
  }
  return body.fields as Record<string, unknown>;
}

function objectOf(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SettingsError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function boolOf(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new SettingsError(`${label} must be a boolean.`);
  return value;
}

function stringOf(value: unknown, label: string, allowEmpty: boolean): string {
  if (typeof value !== "string") throw new SettingsError(`${label} must be a string.`);
  if (/[\r\n]/.test(value)) throw new SettingsError(`${label} cannot contain a newline.`);
  if (!allowEmpty && value.trim() === "") throw new SettingsError(`${label} cannot be empty.`);
  return value;
}

function isPrimitive(value: unknown): boolean {
  return typeof value === "boolean" || typeof value === "number" || typeof value === "string";
}

async function readObject(file: string, note?: (message: string) => void): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readText(file);
  } catch (error) {
    // A timeout, a directory or a permission problem is already a finished message.
    if (error instanceof SettingsError) throw error;
    // The store files are per-machine and gitignored, so a fresh host has none of them.
    // Seed from the tracked <name>.sample.json instead of failing the whole CLI.
    const seeded = isMissing(error) ? await seedFromSample(file, note) : null;
    if (seeded === null) throw new SettingsError(`Cannot read ${path.basename(file)}.`);
    text = seeded;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new SettingsError(`${path.basename(file)} is not valid JSON.`);
  }
  return objectOf(parsed, path.basename(file));
}

/** config.json -> config.sample.json beside it. Ungoverned files have no sample and stay errors. */
function samplePath(file: string): string {
  return path.join(path.dirname(file), `${path.basename(file, ".json")}.sample.json`);
}

/**
 * Copies <name>.sample.json to <name> and returns its text, or null when there is no sample.
 * The sample itself is never written; the copy is exclusive, so a file another process created
 * in the meantime wins the race and is read instead.
 */
async function seedFromSample(file: string, note?: (message: string) => void): Promise<string | null> {
  const sample = samplePath(file);
  let text: string;
  try {
    text = await readText(sample);
  } catch {
    return null;
  }
  try {
    await writeText(file, text, "wx");
  } catch {
    try {
      return await readText(file);
    } catch {
      return null;
    }
  }
  note?.(`${path.basename(file)} was missing — seeded from ${path.basename(sample)}`);
  return text;
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

/**
 * How long one file operation may take before it is abandoned. A hung network home or a
 * dead mount would otherwise block `pi-config` forever; the answer is a clear failure.
 */
const DEFAULT_TIMEOUT_MS = 5_000;

function timeoutMs(): number {
  const raw = Number(process.env.PI_CONFIG_TIMEOUT_MS ?? "");
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_TIMEOUT_MS;
}

/** Reads a file, telling a slow or hung file system apart from a missing file. */
async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, { encoding: "utf8", signal: AbortSignal.timeout(timeoutMs()) });
  } catch (error) {
    throw describeFsError(file, error);
  }
}

/** Writes a file with the same deadline; `flag: "wx"` makes an existing file win. */
async function writeText(file: string, text: string, flag?: "wx"): Promise<void> {
  try {
    await writeFile(file, text, { encoding: "utf8", flag, signal: AbortSignal.timeout(timeoutMs()) });
  } catch (error) {
    throw describeFsError(file, error);
  }
}

/** Turns the file-system failures that are not "missing" into a message a person can act on. */
function describeFsError(file: string, error: unknown): unknown {
  const name = path.basename(file);
  if (isAbort(error)) {
    return new SettingsError(`${name}: no answer within ${timeoutMs()} ms — the file system is slow or hung.`);
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "EISDIR") return new SettingsError(`${name} is a directory, not a JSON file.`);
  if (code === "EACCES" || code === "EPERM") return new SettingsError(`${name} is not readable (permission denied).`);
  if (code === "EROFS") return new SettingsError(`${name}: the file system is read-only.`);
  if (code === "ENOSPC") return new SettingsError(`${name} could not be written: no space left on device.`);
  if (code === "EDQUOT") return new SettingsError(`${name} could not be written: disk quota exceeded.`);
  return error;
}

function isAbort(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

/** Writes text beside the target and renames, so a crash mid-write cannot truncate the module. */
async function writeModule(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeText(tmp, text);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw describeFsError(file, error);
  }
}

async function writeObject(file: string, value: Record<string, unknown>): Promise<void> {
  // Write beside the target and rename, so a crash mid-write cannot truncate the real file.
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeText(tmp, text);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    const described = describeFsError(file, error);
    if (described instanceof SettingsError) throw described;
    throw new SettingsError(`${path.basename(file)} could not be written.`);
  }
}

/** True when the file can be read. A missing file is false; a hung or denied one throws. */
async function exists(file: string): Promise<boolean> {
  try {
    await readText(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
