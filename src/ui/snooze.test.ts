import assert from "node:assert/strict";
import test from "node:test";
import { formatWake, parseSnooze, snoozePresets } from "./snooze.js";

// Thursday 2026-11-12 14:00 local time.
const now = new Date(2026, 10, 12, 14, 0, 0, 0);

test("parseSnooze reads durations", () => {
  assert.equal(parseSnooze("30m", now)?.getTime(), now.getTime() + 30 * 60_000);
  assert.equal(parseSnooze("2h", now)?.getTime(), now.getTime() + 2 * 3_600_000);
  assert.equal(parseSnooze("1h30m", now)?.getTime(), now.getTime() + 90 * 60_000);
  assert.equal(parseSnooze("1d", now)?.getTime(), now.getTime() + 86_400_000);
  assert.equal(parseSnooze("0m", now), undefined);
  assert.equal(parseSnooze("", now), undefined);
  assert.equal(parseSnooze("later", now), undefined);
});

test("parseSnooze reads clock times and days", () => {
  assert.deepEqual(parseSnooze("18:00", now), new Date(2026, 10, 12, 18, 0));
  assert.deepEqual(parseSnooze("9:30", now), new Date(2026, 10, 13, 9, 30));
  assert.deepEqual(parseSnooze("tomorrow", now), new Date(2026, 10, 13, 9, 0));
  assert.deepEqual(parseSnooze("Monday", now), new Date(2026, 10, 16, 9, 0));
  assert.deepEqual(parseSnooze("thursday", now), new Date(2026, 10, 19, 9, 0));
});

test("snoozePresets drops past times and sorts soonest first", () => {
  assert.deepEqual(
    snoozePresets(now).map((option) => option.label),
    ["1 hour", "3 hours", "today 18:00", "tomorrow 09:00", "Monday 09:00"],
  );
  const evening = new Date(2026, 10, 12, 19, 0);
  assert.deepEqual(
    snoozePresets(evening).map((option) => option.label),
    ["1 hour", "3 hours", "tomorrow 09:00", "Monday 09:00"],
  );
});

test("formatWake omits the day for today", () => {
  assert.equal(formatWake(new Date(2026, 10, 12, 18, 0), now), "18:00");
  assert.equal(formatWake(new Date(2026, 10, 16, 9, 0), now), "Mon 09:00");
});
