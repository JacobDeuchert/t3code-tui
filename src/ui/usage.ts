import type { UsageSnapshot } from "../net/types.js";
import type { WelcomeInfo } from "./welcome.js";

const count = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 4 });
const resetTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function usageInfo({ providers, summary }: UsageSnapshot, days: number): WelcomeInfo {
  const rows: [string, string][] = [];
  const hints: string[] = [];
  const access = new Set(summary?.accessRequests?.map((request) => request.provider));
  for (const provider of providers ?? []) {
    const limits = provider.usageLimits;
    if (!provider.enabled || !limits) continue;
    const name = provider.displayName ?? provider.instanceId;
    if (limits.needsUsageAccess) access.add(name);
    if (limits.zeroSpendCap) rows.push([name, "$0 spending cap"]);
    if (limits.unavailable?.reason === "probeFailed") hints.push(`${name}: limit check failed; values may be stale`);
    for (const window of limits.windows) {
      const reset = Date.parse(window.resetsAt ?? "");
      const suffix = Number.isFinite(reset) ? ` · resets ${resetTime.format(reset)}` : "";
      const left = Number((100 - window.usedPercent).toFixed(1));
      rows.push([name, `${window.label} · ${left}% left${suffix}`]);
    }
  }
  if (!rows.length) rows.push(["limits", "No provider limits available"]);
  if (access.size) hints.push(`Allow usage access in T3 Code: ${[...access].join(", ")}`);
  const title = `usage · ${days === 1 ? "today" : `last ${days} days`}`;
  if (!summary) {
    hints.push("Token and cost summary unavailable");
    return { title, rows, hints };
  }

  const byProvider = new Map<string, { tokens: number; cost: number }>();
  let input = 0, cached = 0, output = 0, cost = 0, unpriced = 0;
  for (const bucket of summary.buckets) {
    const t = bucket.totals;
    const incoming = t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens;
    input += incoming;
    cached += t.cachedInputTokens;
    output += t.outputTokens;
    cost += bucket.costUsd;
    unpriced += bucket.unpricedRecords;
    const group = byProvider.get(bucket.provider) ?? { tokens: 0, cost: 0 };
    group.tokens += incoming + t.outputTokens;
    group.cost += bucket.costUsd;
    byProvider.set(bucket.provider, group);
  }
  if (summary.sources.some((source) => source.status === "partial" || source.status === "failed")) {
    hints.push("Some usage sources could not be fully read");
  }
  if (!byProvider.size) {
    rows.push(["tokens", "No usage reported for this period"]);
    return { title, rows, hints };
  }
  const sessions = summary.sources.reduce((sum, source) => sum + source.distinctSessions, 0);
  const totals = (tokens: number, usd: number) => `${count.format(tokens)} tokens · ~$${usd.toFixed(2)}`;
  rows.push(["total", `${totals(input + output, cost)} · ${sessions} sessions`]);
  rows.push(["tokens", `${count.format(input)} in (${count.format(cached)} cached) · ${count.format(output)} out`]);
  for (const [provider, group] of byProvider) rows.push([provider, totals(group.tokens, group.cost)]);
  if (unpriced) hints.push(`Cost excludes ${unpriced} unpriced records`);
  return { title, rows, hints };
}
