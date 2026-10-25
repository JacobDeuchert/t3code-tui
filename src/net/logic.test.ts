import assert from "node:assert/strict";
import test from "node:test";
import * as DateTime from "effect/DateTime";
import {
  deriveThreadState,
  findThreadById,
  latestThreadForProject,
  nextEffort,
  resolveEffort,
  resolveModel,
  threadsForProject,
  truncateThreadTitle,
  withOption,
} from "./logic.js";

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

test("threadsForProject sorts most recent first; findThreadById takes unique prefixes", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const thread = (id: string, updated: string, overrides: object = {}) => ({
    id,
    projectId: "p1",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: null,
    updatedAt: at(updated),
    ...overrides,
  });
  const threads = [
    thread("aa11", "2026-10-01T00:00:00.000Z"),
    thread("aa22", "2026-10-03T00:00:00.000Z"),
    thread("bb33", "2026-10-02T00:00:00.000Z"),
    thread("cc44", "2026-10-04T00:00:00.000Z", { deletedAt: at("2026-10-05T00:00:00.000Z") }),
  ];
  const sorted = threadsForProject(threads as never[], "p1") as { id: string }[];
  assert.deepEqual(sorted.map((item) => item.id), ["aa22", "bb33", "aa11"]);
  assert.equal(findThreadById(threads, "bb").id, "bb33");
  assert.equal(findThreadById(threads, "aa11").id, "aa11");
  assert.throws(() => findThreadById(threads, "aa"), /ambiguous/);
  assert.throws(() => findThreadById(threads, "cc44"), /no thread/);
});

test("resolveEffort: override, then stated, then default; skips prompt-injected choices", () => {
  const config = {
    providers: [{
      instanceId: "claude",
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      models: [
        {
          slug: "opus",
          name: "Opus",
          capabilities: {
            optionDescriptors: [
              { id: "thinking", type: "boolean" },
              {
                id: "effort",
                type: "select",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High", isDefault: true },
                  { id: "ultrathink", label: "Ultrathink" },
                ],
                promptInjectedValues: ["ultrathink"],
              },
            ],
          },
        },
        { slug: "plain", name: "Plain", capabilities: null },
      ],
    }],
  };
  const opus = { instanceId: "claude", model: "opus" };
  assert.equal(resolveEffort(config, opus, undefined)?.value, "high");
  assert.deepEqual(resolveEffort(config, opus, undefined)?.choices, ["low", "high"]);
  const stated = { ...opus, options: [{ id: "effort", value: "low" }] };
  assert.equal(resolveEffort(config, stated, undefined)?.value, "low");
  assert.equal(resolveEffort(config, stated, "high")?.value, "high");
  assert.equal(resolveEffort(config, stated, "bogus")?.value, "low");
  assert.equal(resolveEffort(config, { instanceId: "claude", model: "plain" }, "high"), undefined);
  assert.equal(nextEffort(resolveEffort(config, opus, undefined)!), "low");
});

test("withOption replaces in place or appends", () => {
  assert.deepEqual(withOption(undefined, "effort", "low"), [{ id: "effort", value: "low" }]);
  assert.deepEqual(
    withOption([{ id: "a", value: true }, { id: "effort", value: "high" }], "effort", "low"),
    [{ id: "a", value: true }, { id: "effort", value: "low" }],
  );
});
