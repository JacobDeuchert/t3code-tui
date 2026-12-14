import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { withGhostText } from "./suggestion.js";

const cursor = "\x1b[7m \x1b[0m";
const plain = (text: string) => text;

test("withGhostText: fills the padding after the cursor", () => {
  const line = ` ${cursor}${" ".repeat(18)}`;
  const out = withGhostText(line, "run the tests", plain);
  assert.equal(out, ` ${cursor}run the tests${" ".repeat(5)}`);
  assert.equal(visibleWidth(out), visibleWidth(line));
});

test("withGhostText: truncates to the line, one column kept free", () => {
  const line = ` ${cursor}${" ".repeat(8)}`;
  const out = withGhostText(line, "run the whole test suite", plain);
  assert.equal(visibleWidth(out), visibleWidth(line));
  assert.ok(out.endsWith("… "));
});

test("withGhostText: leaves lines without an end cursor alone", () => {
  assert.equal(withGhostText(" hello   ", "x", plain), " hello   ");
  assert.equal(withGhostText(` a${cursor}b  `, "x", plain), ` a${cursor}b  `);
});
