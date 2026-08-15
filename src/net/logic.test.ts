import assert from "node:assert/strict";
import test from "node:test";
import { deriveThreadState, resolveModel, truncateThreadTitle } from "./logic.js";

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

test("deriveThreadState prioritizes blocked and reports session errors", () => {
  const base = {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    session: null,
    latestTurn: null,
  };
  const derive = (overrides: object = {}) => deriveThreadState({ ...base, ...overrides } as never);
  assert.deepEqual(derive(), { state: "ready" });
  assert.deepEqual(
    derive({ hasPendingUserInput: true }),
    { state: "blocked" },
  );
  assert.deepEqual(
    derive({ session: { status: "error", lastError: "boom" } }),
    { state: "error", detail: "boom" },
  );
});
