import assert from "node:assert/strict";
import test from "node:test";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { SideChatPanel } from "./sidechat.js";

const strip = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

function makePanel(rows = 30) {
  const tui = { terminal: { rows, columns: 80 }, requestRender: () => undefined } as unknown as TUI;
  const submitted: string[] = [];
  const panel = new SideChatPanel(tui, {
    onSubmit: (text) => submitted.push(text),
    onApprovalDecision: () => undefined,
    onQuestionAnswer: () => undefined,
    onQuestionDismiss: () => undefined,
  });
  return { panel, submitted };
}

const longAnswer = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n\n");

test("side chat window fits its share of the screen and shows the newest lines", () => {
  const { panel } = makePanel(30);
  panel.addUserMessage("what is foo?");
  panel.apply({ type: "assistant", messageId: "m1", text: longAnswer });
  const lines = panel.render(80).map(strip);
  assert.ok(lines.length <= 18, `rendered ${lines.length} rows`);
  assert.match(lines[0]!, /side chat · ↑ \d+ more lines/);
  assert.ok(lines.some((line) => line.includes("line 40")), "tail is visible");
  assert.ok(!lines.some((line) => line.includes("what is foo?")), "head scrolled away");
  for (const line of panel.render(80)) assert.ok(visibleWidth(line) <= 80);
});

test("Ctrl+Up scrolls back, Ctrl+Down returns to the tail", () => {
  const { panel } = makePanel(30);
  panel.addUserMessage("what is foo?");
  panel.apply({ type: "assistant", messageId: "m1", text: longAnswer });
  panel.render(80);
  for (let i = 0; i < 10; i++) panel.handleInput("\x1b[1;5A");
  let lines = panel.render(80).map(strip);
  assert.ok(lines.some((line) => line.includes("what is foo?")));
  for (let i = 0; i < 10; i++) panel.handleInput("\x1b[1;5B");
  lines = panel.render(80).map(strip);
  assert.ok(lines.some((line) => line.includes("line 40")));
});

test("assistant updates replace in place and the running footer follows state", () => {
  const { panel } = makePanel();
  panel.apply({ type: "state", runningSince: new Date().toISOString() });
  panel.apply({ type: "assistant", messageId: "m1", text: "Hel" });
  panel.apply({ type: "assistant", messageId: "m1", text: "Hello there" });
  let text = panel.render(80).map(strip).join("\n");
  assert.equal(text.match(/Hel/g)?.length, 1);
  assert.match(text, /Working…/);
  assert.ok(panel.isRunning());
  panel.apply({ type: "state", runningSince: undefined });
  text = panel.render(80).map(strip).join("\n");
  assert.doesNotMatch(text, /Working…/);
  assert.match(text, /Esc close/);
  panel.dispose();
});

test("an approval takes over the window's prompt until answered", () => {
  const decisions: string[] = [];
  const tui = { terminal: { rows: 30, columns: 80 }, requestRender: () => undefined } as unknown as TUI;
  const panel = new SideChatPanel(tui, {
    onSubmit: () => undefined,
    onApprovalDecision: (_id, decision) => decisions.push(decision),
    onQuestionAnswer: () => undefined,
    onQuestionDismiss: () => undefined,
  });
  panel.apply({
    type: "request",
    request: {
      kind: "approval",
      requestId: "r1",
      title: "Run command",
      detail: "ls",
      reason: undefined,
      options: [
        { decision: "accept", label: "Yes" },
        { decision: "decline", label: "No" },
      ],
    },
  });
  assert.ok(panel.showsRequest());
  panel.handleInput("1");
  assert.deepEqual(decisions, ["accept"]);
  assert.ok(!panel.showsRequest());
});
