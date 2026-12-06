import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  PlanError,
  addNote,
  appendStep,
  closePlan,
  createPlan,
  formatList,
  getPlan,
  listPlans,
  pausePlan,
  renderPlan,
  resumePlan,
  setStepState,
  slugify,
} from "../src/plans.ts";

function root(): string {
  return mkdtempSync(path.join(tmpdir(), "plans-test-"));
}

test("slugify keeps words and strips accents", () => {
  assert.equal(slugify("Plan: Agent Manager!"), "plan-agent-manager");
  assert.equal(slugify("Ação Rápida"), "acao-rapida");
  assert.equal(slugify("   "), "plan");
});

test("a new plan is active, has a Start section and a history row", () => {
  const r = root();
  try {
    const plan = createPlan("Migrate sessions", { goal: "Move JSONL to SQLite", root: r });
    assert.equal(plan.id, "migrate-sessions");
    assert.equal(plan.status, "active");
    assert.equal(plan.goal, "Move JSONL to SQLite");
    assert.equal(plan.steps.length, 0);
    assert.match(renderPlan(plan), /## Start/);
    const history = readFileSync(path.join(r, plan.id, "history.jsonl"), "utf8").trim();
    assert.match(history, /"kind":"start"/);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test("duplicate titles get distinct ids", () => {
  const r = root();
  try {
    assert.equal(createPlan("Same", { root: r }).id, "same");
    assert.equal(createPlan("Same", { root: r }).id, "same-2");
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test("append, done and prefix resolution", () => {
  const r = root();
  try {
    const created = createPlan("Voice pipeline", { root: r });
    appendStep(created.id, "Wire the bridge", r);
    const withSteps = appendStep(created.id, "Ship it", r);
    assert.deepEqual(withSteps.steps.map((s) => s.id), [1, 2]);
    setStepState("voice", 1, "done", r);
    const plan = getPlan("voice", r);
    assert.equal(plan.steps[0].state, "done");
    assert.equal(plan.steps[1].state, "todo");
    assert.match(renderPlan(plan), /- \[x\] 1\. Wire the bridge/);
    assert.match(renderPlan(plan), /- \[ \] 2\. Ship it/);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test("ambiguous prefixes are refused", () => {
  const r = root();
  try {
    createPlan("Plan alpha", { root: r });
    createPlan("Plan beta", { root: r });
    assert.throws(() => getPlan("plan", r), PlanError);
    assert.equal(getPlan("plan-a", r).id, "plan-alpha");
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test("pause, resume and close move status and keep events", () => {
  const r = root();
  try {
    const created = createPlan("Migration", { root: r });
    assert.equal(pausePlan(created.id, "waiting for the laptop", r).status, "paused");
    assert.equal(resumePlan(created.id, "", r).status, "active");
    addNote(created.id, "decided to keep JSONL", r);
    const closed = closePlan(created.id, "done", r);
    assert.equal(closed.status, "closed");
    const kinds = closed.history.map((e) => e.kind);
    assert.deepEqual(kinds, ["start", "pause", "resume", "note", "close"]);
    assert.throws(() => appendStep(created.id, "too late", r), PlanError);
    assert.equal(listPlans({ root: r }).length, 0);
    assert.equal(listPlans({ all: true, root: r }).length, 1);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test("formatList shows progress and the next step", () => {
  const r = root();
  try {
    const created = createPlan("Agent plans", { root: r });
    appendStep(created.id, "First", r);
    appendStep(created.id, "Second", r);
    setStepState(created.id, 1, "done", r);
    const text = formatList(listPlans({ root: r }));
    assert.match(text, /1\/2/);
    assert.match(text, /next: 2\. Second/);
    assert.match(formatList([]), /No plans yet/);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});
