import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  PlanError,
  addNote,
  allPlanStats,
  appendStep,
  closePlan,
  closeStore,
  createPlan,
  formatList,
  formatStats,
  getPlan,
  journalPath,
  listPlans,
  pausePlan,
  planStats,
  renderPlan,
  replayJournal,
  resumePlan,
  setStepState,
  slugify,
  storeBlock,
} from "../src/plans.ts";

function store(): string {
  return mkdtempSync(path.join(tmpdir(), "plans-test-"));
}

function done(dir: string): void {
  closeStore(dir);
  rmSync(dir, { recursive: true, force: true });
}

test("slugify keeps words and strips accents", () => {
  assert.equal(slugify("Plan: Agent Manager!"), "plan-agent-manager");
  assert.equal(slugify("Ação Rápida"), "acao-rapida");
  assert.equal(slugify("   "), "plan");
});

test("a new plan is active, has a Start view, one journal line and zero writes", () => {
  const dir = store();
  try {
    const plan = createPlan("Migrate sessions", { goal: "Move JSONL to SQLite", dir });
    assert.equal(plan.id, "migrate-sessions");
    assert.equal(plan.status, "active");
    assert.equal(plan.goal, "Move JSONL to SQLite");
    assert.equal(plan.steps.length, 0);
    assert.match(renderPlan(plan), /## Start/);
    assert.ok(existsSync(path.join(dir, plan.id, "PLAN.md")));
    assert.equal(readFileSync(journalPath(dir), "utf8").trim().split("\n").length, 1);
    const stats = planStats(plan.id, dir);
    assert.equal(stats.writes, 1);
    assert.equal(stats.sessions, 1);
    assert.equal(stats.total, 0);
  } finally {
    done(dir);
  }
});

test("duplicate titles get distinct ids", () => {
  const dir = store();
  try {
    assert.equal(createPlan("Same", { dir }).id, "same");
    assert.equal(createPlan("Same", { dir }).id, "same-2");
  } finally {
    done(dir);
  }
});

test("append, done and prefix resolution", () => {
  const dir = store();
  try {
    const created = createPlan("Voice pipeline", { dir });
    appendStep(created.id, "Wire the bridge", dir);
    const withSteps = appendStep(created.id, "Ship it", dir);
    assert.deepEqual(withSteps.steps.map((s) => s.ordinal), [1, 2]);
    setStepState("voice", 1, "done", dir);
    const plan = getPlan("voice", dir);
    assert.equal(plan.steps[0].state, "done");
    assert.equal(plan.steps[1].state, "todo");
    assert.match(renderPlan(plan), /- \[x\] 1\. Wire the bridge/);
    assert.match(renderPlan(plan), /- \[ \] 2\. Ship it/);
  } finally {
    done(dir);
  }
});

test("ambiguous prefixes are refused", () => {
  const dir = store();
  try {
    createPlan("Plan alpha", { dir });
    createPlan("Plan beta", { dir });
    assert.throws(() => getPlan("plan", dir), PlanError);
    assert.equal(getPlan("plan-a", dir).id, "plan-alpha");
  } finally {
    done(dir);
  }
});

test("pause, resume and close move status and keep the audit rows", () => {
  const dir = store();
  try {
    const created = createPlan("Migration", { dir });
    assert.equal(pausePlan(created.id, "waiting for the laptop", dir).status, "paused");
    assert.equal(resumePlan(created.id, "", dir).status, "active");
    addNote(created.id, "decided to keep JSONL", dir);
    const closed = closePlan(created.id, "done", dir);
    assert.equal(closed.status, "closed");
    assert.ok(closed.closed);
    assert.throws(() => appendStep(created.id, "too late", dir), PlanError);
    assert.equal(listPlans({ dir }).length, 0);
    assert.equal(listPlans({ all: true, dir }).length, 1);
    assert.equal(planStats(created.id, dir).writes, 5);
  } finally {
    done(dir);
  }
});

test("stats count writes and distinct sessions", () => {
  const dir = store();
  try {
    const plan = createPlan("Audit me", { dir, caller: { session: "s1", actor: "cos" } });
    appendStep(plan.id, "One", dir, { session: "s1", actor: "cos" });
    appendStep(plan.id, "Two", dir, { session: "s2", actor: "plan-manager" });
    setStepState(plan.id, 1, "done", dir, { session: "s2", actor: "plan-manager" });
    const stats = planStats(plan.id, dir);
    assert.equal(stats.writes, 4);
    assert.equal(stats.sessions, 2);
    assert.equal(stats.done, 1);
    assert.equal(stats.total, 2);
    assert.equal(stats.daysOpen, 0);
    assert.match(formatStats([stats]), /writes 4 · sessions 2 · steps 1\/2 done/);
    assert.match(formatList(listPlans({ dir }), dir), /next: 2\. Two · 4 write\(s\)/);
    assert.equal(allPlanStats({ dir }).length, 1);
  } finally {
    done(dir);
  }
});

test("the journal rebuilds a deleted database, and replaying twice changes nothing", () => {
  const dir = store();
  try {
    const created = createPlan("Rebuild me", { goal: "survive", dir, caller: { session: "s1", actor: "cos" } });
    appendStep(created.id, "Step one", dir, { session: "s1", actor: "cos" });
    setStepState(created.id, 1, "done", dir, { session: "s1", actor: "cos" });
    addNote(created.id, "a note", dir, { session: "s1", actor: "cos" });
    const before = planStats(created.id, dir);

    closeStore(dir);
    unlinkSync(path.join(dir, "plans.sqlite"));
    assert.equal(replayJournal(dir), 4);

    const after = planStats(created.id, dir);
    assert.equal(after.writes, before.writes);
    assert.equal(after.sessions, before.sessions);
    assert.equal(after.done, 1);
    assert.equal(getPlan(created.id, dir).notes.length, 1);
    assert.equal(replayJournal(dir), 0);
    assert.equal(planStats(created.id, dir).writes, 4);
  } finally {
    done(dir);
  }
});

test("an empty store lists nothing instead of failing", () => {
  const dir = store();
  try {
    assert.match(formatList([], dir), /No plans yet/);
    assert.match(formatStats([]), /No plans yet/);
    assert.equal(replayJournal(dir), 0);
  } finally {
    done(dir);
  }
});

test("the system-prompt block lists open plans and hides closed ones", () => {
  const dir = store();
  try {
    assert.equal(storeBlock(dir), null);
    const first = createPlan("First plan", { dir });
    appendStep(first.id, "Do the thing", dir);
    const second = createPlan("Second plan", { dir });
    pausePlan(second.id, "waiting", dir);
    const third = createPlan("Old plan", { dir });
    closePlan(third.id, "done", dir);

    const block = storeBlock(dir);
    assert.ok(block);
    assert.match(block, /2 open plan\(s\):/);
    assert.match(block, /first-plan · active · 0\/1 done .* next 1\. Do the thing/);
    assert.match(block, /second-plan · paused/);
    assert.doesNotMatch(block, /old-plan/);
    assert.match(block, /1 closed plan\(s\) stay ignored/);
    assert.match(block, /never edit the store by hand/);

    assert.match(storeBlock(dir, 1) ?? "", /and 1 more/);
  } finally {
    done(dir);
  }
});
