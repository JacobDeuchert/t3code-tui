import assert from "node:assert/strict";
import test from "node:test";
import * as DateTime from "effect/DateTime";
import { planVisit, VISIT_THROTTLE_MS } from "./logic.js";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const T0 = "2026-11-18T10:00:00.000Z";
const T1 = "2026-11-18T10:05:00.000Z";
const now = Date.parse("2026-11-18T10:10:00.000Z");

type Shell = Parameters<typeof planVisit>[0];
const shell = (over: Partial<Record<keyof Shell, unknown>> = {}): Shell =>
  ({ updatedAt: at(T1), lastVisitedAt: at(T0), latestRunCompletedAt: null, snoozedUntil: null, ...over }) as Shell;
const fresh = { lastDispatched: undefined, lastDispatchAt: 0, now };

test("planVisit: server without visit tracking sends nothing", () => {
  assert.deepEqual(planVisit(shell({ lastVisitedAt: undefined }), fresh), { kind: "none" });
});

test("planVisit: already visited at or after the update", () => {
  assert.deepEqual(planVisit(shell({ lastVisitedAt: at(T1) }), fresh), { kind: "none" });
});

test("planVisit: unseen update goes out with updatedAt as the watermark", () => {
  assert.deepEqual(planVisit(shell(), fresh), { kind: "now", visitedAt: T1 });
  assert.deepEqual(planVisit(shell({ lastVisitedAt: null }), fresh), { kind: "now", visitedAt: T1 });
});

test("planVisit: a watermark already sent is not sent again (mark-unread stays)", () => {
  const sent = { ...fresh, lastDispatched: Date.parse(T1) };
  assert.deepEqual(planVisit(shell(), sent), { kind: "none" });
});

test("planVisit: streaming updates are throttled", () => {
  const recent = { lastDispatched: Date.parse(T0), lastDispatchAt: now - 4_000, now };
  assert.deepEqual(planVisit(shell(), recent), { kind: "later", delayMs: VISIT_THROTTLE_MS - 4_000 });
});

test("planVisit: an unseen finished run skips the throttle", () => {
  const recent = { lastDispatched: Date.parse(T0), lastDispatchAt: now - 1_000, now };
  assert.deepEqual(planVisit(shell({ latestRunCompletedAt: at(T1) }), recent), {
    kind: "now",
    visitedAt: T1,
  });
});

test("planVisit: a passed snooze end after the update is the watermark", () => {
  const woke = "2026-11-18T10:08:00.000Z";
  assert.deepEqual(planVisit(shell({ snoozedUntil: at(woke) }), fresh), { kind: "now", visitedAt: woke });
  // A snooze still running does not count.
  const later = "2026-11-18T11:00:00.000Z";
  assert.deepEqual(planVisit(shell({ snoozedUntil: at(later) }), fresh), { kind: "now", visitedAt: T1 });
});
