import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { SubagentInfo } from "../net/types.js";
import { SubagentPanel } from "./subagents.js";

const row = (threadId: string, overrides: Partial<SubagentInfo> = {}): SubagentInfo => ({
  threadId,
  title: threadId,
  status: "running",
  progress: undefined,
  startedAt: 0,
  completedAt: undefined,
  canMessage: false,
  ...overrides,
});
const plain = (panel: SubagentPanel, now = 65_000) => panel.render(80, now).map(stripTerminalSequences);

test("hidden without subagents", () => {
  const panel = new SubagentPanel();
  assert.equal(panel.isVisible(), false);
  assert.deepEqual(panel.render(80), []);
  assert.equal(panel.focus(), false);
});

test("lists subagents with elapsed time and progress, plus a hint", () => {
  const panel = new SubagentPanel();
  panel.setRows([row("a", { progress: "Reading x.ts" }), row("b", { status: "done", completedAt: 5_000 })]);
  assert.deepEqual(plain(panel), [
    "  ● a · 1m05s · Reading x.ts",
    "  ✓ b · 5s",
    "  ↓ to view subagents",
  ]);
});

test("focus starts on the first subagent; up past main blurs; enter picks", () => {
  const panel = new SubagentPanel();
  panel.setRows([row("a"), row("b")]);
  assert.ok(panel.focus());
  assert.equal(panel.selected()?.row?.threadId, "a");
  assert.equal(plain(panel)[0], "  ◆ main thread");
  panel.move(1);
  panel.move(1);
  assert.equal(panel.selected()?.row?.threadId, "b");
  panel.move(-2);
  assert.deepEqual(panel.selected(), { row: undefined });
  panel.move(-1);
  assert.equal(panel.isFocused(), false);
});

test("viewing marks the row and offers the way back", () => {
  const panel = new SubagentPanel();
  panel.setRows([row("a"), row("b")]);
  panel.setViewing(row("b"));
  assert.deepEqual(plain(panel), ["  ◆ main thread · esc to return", "  ● a · 1m05s", "  ● b · 1m05s · viewing"]);
  assert.ok(panel.focus());
  assert.equal(panel.selected()?.row?.threadId, "b");
});

test("long lists window around the cursor", () => {
  const panel = new SubagentPanel();
  panel.setRows(Array.from({ length: 10 }, (_, i) => row(`s${i}`)));
  panel.focus();
  panel.move(9);
  const lines = plain(panel);
  assert.ok(lines.includes("    ↑ 4 more"));
  assert.ok(lines.some((line) => line.startsWith("❯ ● s9")));
});
