import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { ThinkingLine } from "./thinking.js";

const plain = (line: ThinkingLine, width: number) => line.render(width).map(stripTerminalSequences);

test("renders nothing until reasoning arrives", () => {
  const line = new ThinkingLine();
  assert.ok(line.isEmpty());
  assert.deepEqual(line.render(80), []);
  assert.equal(line.update("r1", "  \n "), false);
  assert.ok(line.isEmpty());
});

test("collapses whitespace onto one prefixed line", () => {
  const line = new ThinkingLine();
  assert.equal(line.update("r1", "Checking the\n\nexport  dialog."), true);
  assert.deepEqual(plain(line, 80), [" ✻ Checking the export dialog."]);
});

test("a newer item replaces the shown one; repeats are no-ops", () => {
  const line = new ThinkingLine();
  line.update("r1", "first");
  assert.equal(line.update("r1", "first"), false);
  assert.equal(line.update("r2", "second"), true);
  assert.deepEqual(plain(line, 80), [" ✻ second"]);
});

test("long reasoning shows only its last three wrapped lines", () => {
  const line = new ThinkingLine();
  line.update("r1", Array.from({ length: 12 }, (_, i) => `word${i}`).join(" "));
  const rendered = plain(line, 14);
  assert.equal(rendered.length, 3);
  assert.ok(rendered[0]!.startsWith(" ✻ …"));
  assert.ok(rendered.at(-1)!.endsWith("word11"));
});
