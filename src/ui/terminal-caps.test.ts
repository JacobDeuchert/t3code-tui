import assert from "node:assert/strict";
import test from "node:test";
import { capabilitiesFor } from "./terminal-caps.js";

const plain = { images: null, trueColor: true, hyperlinks: false };

test("enables OSC 8 hyperlinks inside herdr panes", () => {
  assert.equal(capabilitiesFor({ TERM_PROGRAM: "herdr" }, plain).hyperlinks, true);
});

test("keeps detection for other terminals", () => {
  assert.deepEqual(capabilitiesFor({ TERM_PROGRAM: "xterm" }, plain), plain);
});
