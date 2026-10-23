import assert from "node:assert/strict";
import test from "node:test";
import * as DateTime from "effect/DateTime";
import { deriveThreadState, latestThreadForProject, resolveModel, truncateThreadTitle } from "./logic.js";

test("truncateThreadTitle flattens whitespace and caps at 60 characters", () => {
  assert.equal(truncateThreadTitle(" first\n  second "), "first second");
  assert.equal(truncateThreadTitle("x".repeat(80)).length, 60);
});

test("resolveModel prefers explicit, then project default, then available provider default", () => {
  const config = {
    providers: [{
      instanceId: "claude",
      driver: "claude-code",
      displayName: "Claude",
      enabled: true,
      installed: true,
      availability: "available",
      models: [{ slug: "sonnet", name: "Sonnet" }, { slug: "opus", name: "Opus", isDefault: true }],
    }],
  } as const;
  assert.equal(resolveModel(undefined, undefined, config)?.model, "opus");
  assert.equal(resolveModel(undefined, { instanceId: "claude", model: "sonnet" }, config)?.model, "sonnet");
  assert.equal(resolveModel({ instanceId: "x", model: "y", label: "chosen" }, undefined, config)?.label, "chosen");
});

test("deriveThreadState prioritizes blocked and reports run failures", () => {
  const base = {
    status: "idle",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunStartedAt: null,
    latestRunRequestedAt: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    lastError: null,
  };
  const derive = (overrides: object = {}) => deriveThreadState({ ...base, ...overrides } as never);
  assert.deepEqual(derive(), { state: "ready" });
  assert.deepEqual(
    derive({ status: "running", pendingRuntimeRequest: { kind: "user_input" } }),
    { state: "blocked" },
  );
  assert.deepEqual(derive({ status: "failed", lastError: "boom" }), { state: "error", detail: "boom" });
  assert.deepEqual(derive({ status: "interrupted" }), { state: "ready" });
});

test("deriveThreadState reports the activity run start and background holds", () => {
  const startedAt = DateTime.makeUnsafe("2026-10-03T12:00:00.000Z");
  const base = {
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: startedAt,
    latestRunStartedAt: null,
    latestRunRequestedAt: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    lastError: null,
  };
  const derive = (overrides: object = {}) => deriveThreadState({ ...base, ...overrides } as never);
  assert.deepEqual(derive(), { state: "running", runningSince: "2026-10-03T12:00:00.000Z" });
  // A dev server left running does not keep the thread "running"; a subagent does.
  const completed = { status: "completed", activityRunStatus: null };
  assert.equal(derive({ ...completed, pendingBackgroundTasks: [{ kind: "command" }] }).state, "ready");
  assert.equal(derive({ ...completed, pendingBackgroundTasks: [{ kind: "subagent" }] }).state, "running");
});

test("latestThreadForProject skips archived/deleted threads and other projects", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const thread = (id: string, overrides: object = {}) => ({
    id,
    projectId: "p1",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: null,
    updatedAt: at("2026-10-01T00:00:00.000Z"),
    ...overrides,
  });
  const threads = [
    thread("old", { latestUserMessageAt: at("2026-10-02T00:00:00.000Z") }),
    thread("new", { latestUserMessageAt: at("2026-10-03T00:00:00.000Z") }),
    thread("archived", { archivedAt: at("2026-10-04T00:00:00.000Z"), updatedAt: at("2026-10-04T00:00:00.000Z") }),
    thread("other", { projectId: "p2", updatedAt: at("2026-10-05T00:00:00.000Z") }),
  ];
  const latest = latestThreadForProject(threads as never[], "p1") as { id: string } | undefined;
  assert.equal(latest?.id, "new");
});
