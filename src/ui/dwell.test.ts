import assert from "node:assert/strict";
import test from "node:test";
import { FOCUS_DWELL_MS, FocusDwell } from "./dwell.js";

test("focus counts as looking only once it has stayed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen: boolean[] = [];
  const dwell = new FocusDwell(() => seen.push(dwell.viewing));
  assert.equal(dwell.viewing, true);
  dwell.set(false);
  dwell.set(true);
  t.mock.timers.tick(FOCUS_DWELL_MS - 1);
  assert.equal(dwell.viewing, false);
  t.mock.timers.tick(1);
  assert.equal(dwell.viewing, true);
  assert.deepEqual(seen, [false, true]);
});

test("focus passing through never counts as looking", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen: boolean[] = [];
  const dwell = new FocusDwell(() => seen.push(dwell.viewing));
  dwell.set(false);
  dwell.set(true);
  t.mock.timers.tick(100);
  dwell.set(false);
  t.mock.timers.tick(FOCUS_DWELL_MS * 2);
  assert.equal(dwell.viewing, false);
  assert.deepEqual(seen, [false]);
});
