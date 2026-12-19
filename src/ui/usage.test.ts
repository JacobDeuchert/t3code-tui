import assert from "node:assert/strict";
import test from "node:test";
import { usageWindow } from "../net/session.js";
import { parseSlashCommand } from "./commands.js";
import { usageInfo } from "./usage.js";

test("/usage accepts a period and counts inclusive local days", () => {
  assert.deepEqual(parseSlashCommand("/usage"), { name: "usage" });
  assert.deepEqual(parseSlashCommand("/usage 7d"), { name: "usage", arg: "7d" });
  const now = new Date(2026, 0, 3, 0, 15);
  assert.equal(usageWindow(7, now).sinceDay, "2025-12-28");
  assert.equal(usageWindow(1, now).sinceDay, "2026-01-03");
  assert.equal(usageWindow(7, now).untilDay, "2026-01-03");
});

test("usage aggregates cache reads and writes, counts sessions once and flags incomplete prices", () => {
  const bucket = {
    provider: "pi", costUsd: 1.25, unpricedRecords: 1,
    totals: { uncachedInputTokens: 10, cachedInputTokens: 20, cacheCreationTokens: 5, outputTokens: 15 },
  };
  const info = usageInfo({
    providers: [],
    summary: {
      buckets: [bucket, bucket],
      sources: [{ status: "ok", distinctSessions: 3 }],
      accessRequests: [{ provider: "claude" }],
    },
  }, 30);
  const rows = Object.fromEntries(info.rows);
  assert.equal(rows.total, "100 tokens · ~$2.50 · 3 sessions");
  assert.equal(rows.tokens, "70 in (40 cached) · 30 out");
  assert.equal(rows.pi, "100 tokens · ~$2.50");
  assert.match(info.hints!.join(" "), /claude.*2 unpriced/);
});

test("limits remain visible when the usage summary fails", () => {
  const info = usageInfo({
    providers: [{
      instanceId: "codex", driver: "codex", enabled: true, installed: true, models: [],
      usageLimits: { windows: [{ label: "Weekly", usedPercent: 28.5, resetsAt: "2026-12-20T00:00:00Z" }] },
    }],
    summary: undefined,
  }, 7);
  assert.match(Object.fromEntries(info.rows).codex ?? "", /^Weekly · 71.5% left · resets /);
  assert.match(info.hints!.join(" "), /unavailable/);
});
