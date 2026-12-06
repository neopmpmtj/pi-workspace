// The plan store: one folder per plan, a canonical plan.json, an append-only
// history.jsonl, and a rendered PLAN.md. Pure file I/O — no model, no network.
//
// Every other entry point (the /plan slash command and scripts/plan.ts) calls
// these functions, so the store has exactly one writer.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export type PlanStatus = "active" | "paused" | "closed";
export type StepState = "todo" | "doing" | "done";

export interface Step {
  id: number;
  text: string;
  state: StepState;
  updated: string;
}

export interface PlanEvent {
  at: string;
  kind: string;
  text: string;
}

export interface Plan {
  id: string;
  title: string;
  status: PlanStatus;
  goal: string;
  created: string;
  updated: string;
  steps: Step[];
  notes: PlanEvent[];
  history: PlanEvent[];
}

export class PlanError extends Error {}

/** `~/.pi/agent-plan-manager/plan-manager/plans`, overridable for tests. */
export function plansRoot(override?: string): string {
  if (override) return override;
  const fromEnv = process.env.PI_PLAN_ROOT;
  if (fromEnv && fromEnv.trim() !== "") return fromEnv;
  return path.join(import.meta.dirname, "..", "plans");
}

function now(): string {
  return new Date().toISOString();
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "plan" : slug;
}

function planDir(root: string, id: string): string {
  return path.join(root, id);
}

function planFile(root: string, id: string): string {
  return path.join(planDir(root, id), "plan.json");
}

function readPlanFile(root: string, id: string): Plan {
  const file = planFile(root, id);
  if (!existsSync(file)) throw new PlanError(`no plan "${id}"`);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Plan;
  } catch (error) {
    throw new PlanError(`plan "${id}" has an unreadable plan.json (${(error as Error).message})`);
  }
}

/** Ids on disk, newest first. Broken folders are skipped rather than fatal. */
export function planIds(root: string = plansRoot()): string[] {
  if (!existsSync(root)) return [];
  const found: { id: string; updated: string }[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const plan = readPlanFile(root, entry.name);
      found.push({ id: plan.id, updated: plan.updated });
    } catch {
      // A folder without a readable plan.json is not a plan.
    }
  }
  return found.sort((a, b) => b.updated.localeCompare(a.updated)).map((p) => p.id);
}

/** Exact id, else a unique prefix. Ambiguity and misses are errors, never guesses. */
export function resolvePlan(root: string, token: string): Plan {
  const wanted = token.trim();
  if (wanted === "") throw new PlanError("which plan? give an id (see /plan list)");
  const ids = planIds(root);
  if (ids.includes(wanted)) return readPlanFile(root, wanted);
  const matches = ids.filter((id) => id.startsWith(wanted));
  if (matches.length === 1) return readPlanFile(root, matches[0]);
  if (matches.length === 0) throw new PlanError(`no plan matches "${wanted}"`);
  throw new PlanError(`"${wanted}" is ambiguous: ${matches.join(", ")}`);
}

function save(plan: Plan, root: string, events: PlanEvent[] = []): Plan {
  plan.updated = now();
  plan.history.push(...events);
  const dir = planDir(root, plan.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(planFile(root, plan.id), `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  writeFileSync(path.join(dir, "PLAN.md"), `${renderPlan(plan)}\n`, "utf8");
  if (events.length > 0) {
    appendFileSync(path.join(dir, "history.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  }
  return plan;
}

export function createPlan(title: string, options: { goal?: string; status?: PlanStatus; root?: string } = {}): Plan {
  const clean = title.trim();
  if (clean === "") throw new PlanError("a plan needs a title");
  const root = plansRoot(options.root);
  mkdirSync(root, { recursive: true });
  const base = slugify(clean);
  let id = base;
  for (let n = 2; existsSync(planDir(root, id)); n += 1) id = `${base}-${n}`;
  const at = now();
  const plan: Plan = {
    id,
    title: clean,
    status: options.status ?? "active",
    goal: (options.goal ?? "").trim(),
    created: at,
    updated: at,
    steps: [],
    notes: [],
    history: [],
  };
  return save(plan, root, [{ at, kind: "start", text: `Started "${clean}".` }]);
}

export function listPlans(options: { all?: boolean; root?: string } = {}): Plan[] {
  const root = plansRoot(options.root);
  return planIds(root)
    .map((id) => readPlanFile(root, id))
    .filter((plan) => options.all === true || plan.status !== "closed");
}

export function getPlan(token: string, root: string = plansRoot()): Plan {
  return resolvePlan(root, token);
}

export function appendStep(token: string, text: string, root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  const clean = text.trim();
  if (clean === "") throw new PlanError("what should be appended? give the step text");
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; resume it or open a new one`);
  const at = now();
  const id = plan.steps.reduce((max, step) => Math.max(max, step.id), 0) + 1;
  plan.steps.push({ id, text: clean, state: "todo", updated: at });
  return save(plan, root, [{ at, kind: "append", text: `${id}. ${clean}` }]);
}

export function setStepState(token: string, index: number, state: StepState, root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  const step = plan.steps.find((s) => s.id === index);
  if (!step) throw new PlanError(`plan "${plan.id}" has no step ${index}`);
  const at = now();
  step.state = state;
  step.updated = at;
  return save(plan, root, [{ at, kind: state === "done" ? "done" : state, text: `${step.id}. ${step.text}` }]);
}

export function addNote(token: string, text: string, root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  const clean = text.trim();
  if (clean === "") throw new PlanError("what is the note? give its text");
  const at = now();
  const event: PlanEvent = { at, kind: "note", text: clean };
  plan.notes.push(event);
  return save(plan, root, [event]);
}

export function pausePlan(token: string, reason = "", root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; resume it first`);
  const at = now();
  plan.status = "paused";
  const why = reason.trim();
  return save(plan, root, [{ at, kind: "pause", text: why === "" ? "Paused." : `Paused: ${why}` }]);
}

export function resumePlan(token: string, note = "", root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is closed; open a new plan instead`);
  const at = now();
  plan.status = "active";
  const text = note.trim();
  return save(plan, root, [{ at, kind: "resume", text: text === "" ? "Resumed." : `Resumed: ${text}` }]);
}

export function closePlan(token: string, summary = "", root: string = plansRoot()): Plan {
  const plan = resolvePlan(root, token);
  if (plan.status === "closed") throw new PlanError(`plan "${plan.id}" is already closed`);
  const at = now();
  plan.status = "closed";
  const text = summary.trim();
  if (text !== "") plan.notes.push({ at, kind: "close", text });
  return save(plan, root, [{ at, kind: "close", text: text === "" ? "Closed." : `Closed: ${text}` }]);
}

/** Markdown view written to PLAN.md and printed by /plan show. */
export function renderPlan(plan: Plan): string {
  const done = plan.steps.filter((s) => s.state === "done").length;
  const lines: string[] = [
    `# ${plan.title}`,
    "",
    `**Id:** \`${plan.id}\` · **Status:** ${plan.status} · **Steps:** ${done}/${plan.steps.length} done`,
    `**Created:** ${day(plan.created)} · **Updated:** ${day(plan.updated)}`,
    "",
    "## Goal",
    "",
    plan.goal === "" ? "_No goal recorded._" : plan.goal,
    "",
    "## Start",
    "",
    `Started ${day(plan.created)}.`,
    "",
    "## Steps",
    "",
  ];
  if (plan.steps.length === 0) lines.push("_No steps yet._");
  for (const step of plan.steps) {
    const box = step.state === "done" ? "[x]" : step.state === "doing" ? "[-]" : "[ ]";
    lines.push(`- ${box} ${step.id}. ${step.text}`);
  }
  lines.push("", "## Notes", "");
  if (plan.notes.length === 0) lines.push("_No notes yet._");
  for (const note of plan.notes) lines.push(`- ${day(note.at)} · ${note.text}`);
  lines.push("", "## Timeline", "");
  for (const event of plan.history) lines.push(`- ${event.at} · ${event.kind} · ${event.text}`);
  return lines.join("\n");
}

/** One line per plan for /plan list. */
export function formatList(plans: Plan[]): string {
  if (plans.length === 0) return "No plans yet. Start one with /plan new <title>";
  const rows = plans.map((plan) => {
    const done = plan.steps.filter((s) => s.state === "done").length;
    const next = plan.steps.find((s) => s.state !== "done");
    return {
      status: plan.status.padEnd(6),
      id: plan.id.padEnd(28),
      steps: `${done}/${plan.steps.length}`.padEnd(6),
      updated: day(plan.updated),
      title: plan.title,
      next: next ? `next: ${next.id}. ${next.text}` : "no open steps",
    };
  });
  return rows
    .map((r) => `${r.status} ${r.id} ${r.steps} ${r.updated}  ${r.title}\n         ${r.next}`)
    .join("\n");
}
