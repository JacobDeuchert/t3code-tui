import assert from "node:assert/strict";
import test from "node:test";
import { presentGoal } from "./goal.js";

test("presentGoal titles an active goal by whether the agent works on it", () => {
  const goal = { objective: "ship it", status: "active" } as const;
  assert.equal(presentGoal(goal, true).title, "Pursuing goal");
  assert.equal(presentGoal(goal, false).title, "Goal set");
  assert.equal(presentGoal({ ...goal, status: "budget_limited" }, true).title, "Goal reached its token budget");
});

test("presentGoal summarizes tokens, time and checks", () => {
  assert.equal(
    presentGoal(
      { objective: "x", status: "active", tokensUsed: 12_400, tokenBudget: 500_000, timeUsedSeconds: 125, checks: 3 },
      true,
    ).usage,
    "12k / 500k tokens · 2m05s · 3 checks",
  );
  assert.equal(presentGoal({ objective: "x", status: "active", tokensUsed: 0, timeUsedSeconds: 30 }, true).usage, undefined);
  assert.equal(presentGoal({ objective: "x", status: "active", checks: 1 }, true).usage, "1 check");
});

test("presentGoal flattens and caps the objective", () => {
  assert.equal(presentGoal({ objective: "fix\n  the   tests", status: "paused" }, false).objective, "fix the tests");
  const long = presentGoal({ objective: "y".repeat(300), status: "paused" }, false).objective;
  assert.equal(long.length, 120);
  assert.ok(long.endsWith("…"));
});
