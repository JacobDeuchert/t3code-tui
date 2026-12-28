import assert from "node:assert/strict";
import test from "node:test";
import type { ThreadCandidate } from "../net/types.js";
import { Picker, threadItems } from "./picker.js";

test("Enter confirms the preselected effort without moving the cursor", () => {
  const items = ["low", "medium", "high"].map((value) => ({ value, label: value }));
  let picked: string | undefined;
  const picker = new Picker("Effort", items, (value) => { picked = value; }, assert.fail, "high");
  picker.handleInput("\r");
  assert.equal(picked, "high");
});

const thread = (id: string, settled: boolean): ThreadCandidate => ({
  id,
  title: `t-${id}`,
  activeAt: 0,
  state: "ready",
  model: "Claude / Opus",
  settled,
});

test("threadItems lists unsettled threads first, settled ones below with a marker", () => {
  const items = threadItems([thread("a", true), thread("b", false), thread("c", true), thread("d", false)], 0);
  assert.deepEqual(items.map((item) => item.value), ["b", "d", "a", "c"]);
  assert.equal(items[0]!.label, "t-b");
  assert.equal(items[2]!.label, "✓ t-a");
  assert.match(items[2]!.description ?? "", /settled/);
  assert.doesNotMatch(items[0]!.description ?? "", /settled/);
});
