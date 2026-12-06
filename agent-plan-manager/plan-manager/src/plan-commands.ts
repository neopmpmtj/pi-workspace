// The one verb table behind both entry points: the /plan slash command and
// scripts/plan.ts. Argument parsing returns text; the caller decides where it
// goes (stdout, or a chat message).
import {
  PlanError,
  addNote,
  allPlanStats,
  appendStep,
  closePlan,
  createPlan,
  formatList,
  formatStats,
  getPlan,
  listPlans,
  pausePlan,
  planStats,
  renderPlan,
  resumePlan,
  setStepState,
  type Caller,
  type StepState,
} from "./plans.ts";
import { storeDir } from "./db.ts";

export const PLAN_HELP = `Plans — deterministic, one SQLite store with an append-only journal.

  /plan new <title> [--goal "the outcome"]
  /plan list [--all]              open plans; --all includes closed
  /plan show <id>                 the whole plan, Start section included
  /plan append <id> <step>        add a pending step
  /plan done <id> <n>             mark step n done
  /plan doing <id> <n>            mark step n in progress
  /plan todo <id> <n>             put step n back in the queue
  /plan note <id> <text>          record a decision or note
  /plan pause <id> [reason]       stop carrying on, keep it open
  /plan resume <id> [note]        carry on again
  /plan close <id> [summary]      finish it
  /plan stats [<id>] [--all]      writes, sessions, days open, done/total

An id may be any unique prefix. Steps are numbered from 1 and keep their number.`;

function stepStateFor(verb: string): StepState | null {
  if (verb === "done") return "done";
  if (verb === "doing") return "doing";
  if (verb === "todo") return "todo";
  return null;
}

function words(list: string[]): string {
  return list.join(" ").trim();
}

function stepIndex(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new PlanError(`"${raw ?? ""}" is not a step number`);
  return n;
}

/** `/plan <verb> ...` as text. Throws PlanError for anything the user must fix. */
export function runPlanCommand(argv: string[], dir?: string, meta: Caller = {}): string {
  const where = dir ?? storeDir();
  const [verb = "", ...rest] = argv;
  if (verb === "" || verb === "help" || verb === "--help") return PLAN_HELP;

  if (verb === "new") {
    const goalAt = rest.indexOf("--goal");
    const goalWords = goalAt === -1 ? [] : rest.slice(goalAt + 1);
    const titleWords = goalAt === -1 ? rest : rest.slice(0, goalAt);
    const title = words(titleWords);
    if (title === "") throw new PlanError("a plan needs a title: /plan new <title>");
    const plan = createPlan(title, { goal: words(goalWords), dir: where, caller: meta });
    return `Created and started ${plan.id}\n\n${renderPlan(plan)}`;
  }

  if (verb === "list") {
    const all = rest.includes("--all");
    return formatList(listPlans({ all, dir: where }), where);
  }

  if (verb === "stats") {
    if (rest.length === 0) return formatStats(allPlanStats({ dir: where }));
    if (rest[0] === "--all") return formatStats(allPlanStats({ all: true, dir: where }));
    return formatStats([planStats(rest[0], where)]);
  }

  const [token, ...tail] = rest;
  if (!token) throw new PlanError(`/plan ${verb} needs a plan id (see /plan list)`);

  if (verb === "show") return renderPlan(getPlan(token, where));

  if (verb === "append") {
    const plan = appendStep(token, words(tail), where, meta);
    const added = plan.steps[plan.steps.length - 1];
    return `Appended to ${plan.id}\n\n- [ ] ${added.ordinal}. ${added.text}\n\nSteps: ${plan.steps.filter((s) => s.state === "done").length}/${plan.steps.length} done.`;
  }

  const state = stepStateFor(verb);
  if (state !== null) {
    const index = stepIndex(tail[0]);
    const plan = setStepState(token, index, state, where, meta);
    const done = plan.steps.filter((s) => s.state === "done").length;
    return `${plan.id}: step ${index} is ${state}.\n\nSteps: ${done}/${plan.steps.length} done.`;
  }

  if (verb === "note") {
    const plan = addNote(token, words(tail), where, meta);
    return `Noted on ${plan.id}: ${plan.notes[plan.notes.length - 1].text}`;
  }

  if (verb === "pause") {
    const plan = pausePlan(token, words(tail), where, meta);
    return `Paused ${plan.id}. ${plan.steps.filter((s) => s.state !== "done").length} step(s) still open.`;
  }

  if (verb === "resume") {
    const plan = resumePlan(token, words(tail), where, meta);
    const next = plan.steps.find((s) => s.state !== "done");
    return `Resumed ${plan.id}.${next ? ` Next: ${next.ordinal}. ${next.text}` : " No open steps."}`;
  }

  if (verb === "close") {
    const plan = closePlan(token, words(tail), where, meta);
    const open = plan.steps.filter((s) => s.state !== "done").length;
    return `Closed ${plan.id}.${open > 0 ? ` ${open} step(s) were still open.` : " All steps done."}`;
  }

  throw new PlanError(`unknown verb "${verb}"\n\n${PLAN_HELP}`);
}
