import assert from "node:assert/strict";
import test from "node:test";
import { ActivityGroupLine } from "./activityGroup.js";

const call = (suffix: string, extra: { failed?: boolean; running?: boolean } = {}) => ({
  label: "Bash",
  suffix,
  failed: extra.failed ?? false,
  running: extra.running ?? false,
});

test("a single call renders like an ungrouped line", () => {
  const line = new ActivityGroupLine("Bash");
  line.upsert("a", call(" · ls …", { running: true }));
  assert.equal(line.render(), "Bash · ls …");
});

test("folds calls into a count plus the latest started call", () => {
  const line = new ActivityGroupLine("Bash");
  line.upsert("a", call(" · ls"));
  line.upsert("b", call(" · git status …", { running: true }));
  assert.equal(line.render(), "Bash ×2 · git status …");
  // Finishing an earlier call doesn't make it "latest" again.
  line.upsert("a", call(" ✗ ls (failed)", { failed: true }));
  line.upsert("b", call(" · git status"));
  assert.equal(line.render(), "Bash ×2 · git status (1 failed)");
});
