import assert from "node:assert/strict";
import test from "node:test";
import { capabilitiesFor } from "./terminal-caps.js";

const plain = { images: null, trueColor: true, hyperlinks: false };

test("enables OSC 8 hyperlinks inside herdr panes", () => {
  assert.equal(capabilitiesFor({ TERM_PROGRAM: "herdr" }, plain).hyperlinks, true);
});

test("draws images inside herdr panes unless turned off", () => {
  assert.equal(capabilitiesFor({ TERM_PROGRAM: "herdr" }, plain).images, "kitty");
  assert.equal(capabilitiesFor({ TERM_PROGRAM: "herdr", T3T_IMAGES: "0" }, plain).images, null);
});

test("keeps detection for other terminals", () => {
  assert.deepEqual(capabilitiesFor({ TERM_PROGRAM: "xterm" }, plain), plain);
});
