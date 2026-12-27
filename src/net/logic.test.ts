import assert from "node:assert/strict";
import test from "node:test";
import * as DateTime from "effect/DateTime";
import {
  deriveThreadState,
  offeredPromptSuggestion,
  summarizeBackgroundWork,
  supportsNativeGoals,
  threadGoal,
  favoriteUnavailableReason,
  findThreadById,
  listSubagents,
  latestThreadForProject,
  modelChangeBlockReason,
  matchEffort,
  pendingRequest,
  promptCacheExpiry,
  resolveEffort,
  resolveModel,
  runtimeModeFor,
  sideChatsOf,
  sideChatTitle,
  threadsForProject,
  threadSupportsProviderHandoff,
  truncateThreadTitle,
  withOption,
} from "./logic.js";

test("truncateThreadTitle flattens whitespace and caps at 60 characters", () => {
  assert.equal(truncateThreadTitle(" first\n  second "), "first second");
  assert.equal(truncateThreadTitle("x".repeat(80)).length, 60);
});

test("resolveModel prefers explicit, then project default, then available provider default", () => {
  const config = {
    providers: [{
      instanceId: "claude",
      driver: "claude-code",
      displayName: "Claude",
      enabled: true,
      installed: true,
      availability: "available",
      models: [{ slug: "sonnet", name: "Sonnet" }, { slug: "opus", name: "Opus", isDefault: true }],
    }],
  } as const;
  assert.equal(resolveModel(undefined, undefined, config)?.model, "opus");
  assert.equal(resolveModel(undefined, { instanceId: "claude", model: "sonnet" }, config)?.model, "sonnet");
  assert.equal(resolveModel({ instanceId: "x", model: "y", label: "chosen" }, undefined, config)?.label, "chosen");
});

test("runtimeModeFor uses auto for Claude and full access elsewhere", () => {
  const provider = { displayName: "", enabled: true, installed: true, models: [] };
  const config = {
    providers: [
      { ...provider, instanceId: "claude", driver: "claudeAgent" },
      { ...provider, instanceId: "codex", driver: "codex" },
    ],
  };
  assert.equal(runtimeModeFor(config, "claude"), "auto");
  assert.equal(runtimeModeFor(config, "codex"), "full-access");
  assert.equal(runtimeModeFor(config, "missing"), "full-access");
});

test("deriveThreadState prioritizes blocked and reports run failures", () => {
  const base = {
    status: "idle",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunStartedAt: null,
    latestRunRequestedAt: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    lastError: null,
  };
  const derive = (overrides: object = {}) => deriveThreadState({ ...base, ...overrides } as never);
  assert.deepEqual(derive(), { state: "ready" });
  assert.deepEqual(
    derive({ status: "running", pendingRuntimeRequest: { kind: "user_input" } }),
    { state: "blocked" },
  );
  assert.deepEqual(derive({ status: "failed", lastError: "boom" }), { state: "error", detail: "boom" });
  assert.deepEqual(derive({ status: "interrupted" }), { state: "ready" });
});

test("deriveThreadState reports the activity run start and background holds", () => {
  const startedAt = DateTime.makeUnsafe("2026-10-03T12:00:00.000Z");
  const base = {
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: startedAt,
    latestRunStartedAt: null,
    latestRunRequestedAt: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    lastError: null,
  };
  const derive = (overrides: object = {}) => deriveThreadState({ ...base, ...overrides } as never);
  assert.deepEqual(derive(), { state: "running", runningSince: "2026-10-03T12:00:00.000Z" });
  // A dev server left running does not keep the thread "running"; a subagent does.
  const completed = { status: "completed", activityRunStatus: null };
  assert.equal(derive({ ...completed, pendingBackgroundTasks: [{ kind: "command" }] }).state, "ready");
  assert.equal(derive({ ...completed, pendingBackgroundTasks: [{ kind: "subagent" }] }).state, "running");
  assert.equal(derive({ ...completed, pendingBackgroundTasks: [{ kind: "monitor" }] }).state, "ready");
  assert.equal(
    derive({ ...completed, pendingBackgroundTasks: [{ kind: "monitor", awaited: true }] }).state,
    "running",
  );
});

test("deriveThreadState marks a completed turn held by awaited work as waiting", () => {
  const endedAt = DateTime.makeUnsafe("2026-11-12T09:22:00.000Z");
  const derive = (overrides: object) =>
    deriveThreadState({
      status: "completed",
      activityRunStatus: null,
      activityRunStartedAt: null,
      latestRunStartedAt: DateTime.makeUnsafe("2026-11-12T09:20:00.000Z"),
      latestRunRequestedAt: null,
      latestRunCompletedAt: endedAt,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      lastError: null,
      ...overrides,
    } as never);
  assert.deepEqual(
    derive({
      pendingBackgroundTasks: [
        { kind: "command", awaited: true, description: "Run Structure tests" },
        { kind: "command", description: "dev server" },
      ],
    }),
    { state: "running", waitingOn: "Waiting · Run Structure tests", runningSince: "2026-11-12T09:22:00.000Z" },
  );
  assert.equal(
    derive({ pendingBackgroundTasks: [{ kind: "subagent" }, { kind: "subagent" }] }).waitingOn,
    "Waiting on 2 subagents",
  );
  assert.equal(derive({ pendingBackgroundTasks: [{ kind: "background_task" }] }).waitingOn, "Waiting on a task");
  // A live turn is "Working…", never waiting, even with awaited work alongside.
  assert.equal(
    derive({ status: "running", activityRunStatus: "running", pendingBackgroundTasks: [{ kind: "subagent" }] })
      .waitingOn,
    undefined,
  );
});

test("summarizeBackgroundWork counts each kind, holding work first", () => {
  assert.equal(summarizeBackgroundWork([]), undefined);
  assert.equal(
    summarizeBackgroundWork([
      { kind: "command" },
      { kind: "command" },
      { kind: "monitor" },
      { kind: "subagent" },
    ]),
    "1 subagent, 1 monitor, 2 shells",
  );
});

test("latestThreadForProject skips archived/deleted threads and other projects", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const thread = (id: string, overrides: object = {}) => ({
    id,
    projectId: "p1",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: null,
    updatedAt: at("2026-10-01T00:00:00.000Z"),
    lineage: {},
    ...overrides,
  });
  const threads = [
    thread("old", { latestUserMessageAt: at("2026-10-02T00:00:00.000Z") }),
    thread("new", { latestUserMessageAt: at("2026-10-03T00:00:00.000Z") }),
    thread("archived", { archivedAt: at("2026-10-04T00:00:00.000Z"), updatedAt: at("2026-10-04T00:00:00.000Z") }),
    thread("other", { projectId: "p2", updatedAt: at("2026-10-05T00:00:00.000Z") }),
  ];
  const latest = latestThreadForProject(threads as never[], "p1") as { id: string } | undefined;
  assert.equal(latest?.id, "new");
});

test("threadsForProject sorts most recent first; findThreadById takes unique prefixes", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const thread = (id: string, updated: string, overrides: object = {}) => ({
    id,
    projectId: "p1",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: null,
    updatedAt: at(updated),
    lineage: {},
    ...overrides,
  });
  const threads = [
    thread("side", "2026-10-06T00:00:00.000Z", { lineage: { sideChat: true, parentThreadId: "aa11" } }),
    thread("aa11", "2026-10-01T00:00:00.000Z"),
    thread("aa22", "2026-10-03T00:00:00.000Z"),
    thread("bb33", "2026-10-02T00:00:00.000Z"),
    thread("cc44", "2026-10-04T00:00:00.000Z", { deletedAt: at("2026-10-05T00:00:00.000Z") }),
  ];
  const sorted = threadsForProject(threads as never[], "p1") as { id: string }[];
  assert.deepEqual(sorted.map((item) => item.id), ["aa22", "bb33", "aa11"]);
  assert.equal(findThreadById(threads, "bb").id, "bb33");
  assert.equal(findThreadById(threads, "aa11").id, "aa11");
  assert.throws(() => findThreadById(threads, "aa"), /ambiguous/);
  assert.throws(() => findThreadById(threads, "cc44"), /no thread/);
});

test("resolveEffort: override, then stated, then default; skips prompt-injected choices", () => {
  const config = {
    providers: [{
      instanceId: "claude",
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      models: [
        {
          slug: "opus",
          name: "Opus",
          capabilities: {
            optionDescriptors: [
              { id: "thinking", type: "boolean" },
              {
                id: "effort",
                type: "select",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High", isDefault: true },
                  { id: "ultrathink", label: "Ultrathink" },
                ],
                promptInjectedValues: ["ultrathink"],
              },
            ],
          },
        },
        { slug: "plain", name: "Plain", capabilities: null },
      ],
    }],
  };
  const opus = { instanceId: "claude", model: "opus" };
  assert.equal(resolveEffort(config, opus, undefined)?.value, "high");
  assert.deepEqual(resolveEffort(config, opus, undefined)?.choices, ["low", "high"]);
  const stated = { ...opus, options: [{ id: "effort", value: "low" }] };
  assert.equal(resolveEffort(config, stated, undefined)?.value, "low");
  assert.equal(resolveEffort(config, stated, "high")?.value, "high");
  assert.equal(resolveEffort(config, stated, "bogus")?.value, "low");
  assert.equal(resolveEffort(config, { instanceId: "claude", model: "plain" }, "high"), undefined);
  assert.equal(matchEffort(resolveEffort(config, opus, undefined)!, " LOW "), "low");
  assert.equal(matchEffort(resolveEffort(config, opus, undefined)!, "max"), undefined);
});

test("resolveEffort reads OpenCode's variant select as effort", () => {
  const config = {
    providers: [{
      instanceId: "opencode",
      driver: "opencode",
      enabled: true,
      installed: true,
      models: [{
        slug: "openai/gpt-6.1-sol-fast",
        name: "GPT-6.1 Sol Fast",
        capabilities: {
          optionDescriptors: [
            { id: "agent", type: "select", options: [{ id: "build", label: "Build" }] },
            {
              id: "variant",
              type: "select",
              options: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }],
              currentValue: "medium",
            },
          ],
        },
      }],
    }],
  };
  const effort = resolveEffort(config, { instanceId: "opencode", model: "openai/gpt-6.1-sol-fast" }, "high");
  assert.equal(effort?.optionId, "variant");
  assert.equal(effort?.value, "high");
});

test("resolveEffort reads Antigravity's thought_level select as effort", () => {
  const config = {
    providers: [{
      instanceId: "antigravity",
      driver: "antigravity",
      enabled: true,
      installed: true,
      models: [{
        slug: "gemini-helium",
        name: "Gemini Helium",
        capabilities: {
          optionDescriptors: [{
            id: "thought_level",
            type: "select",
            options: [{ id: "medium", label: "Medium" }, { id: "high", label: "High" }],
            currentValue: "high",
          }],
        },
      }],
    }],
  };
  const effort = resolveEffort(config, { instanceId: "antigravity", model: "gemini-helium" }, "medium");
  assert.equal(effort?.optionId, "thought_level");
  assert.equal(effort?.value, "medium");
});

test("withOption replaces in place or appends", () => {
  assert.deepEqual(withOption(undefined, "effort", "low"), [{ id: "effort", value: "low" }]);
  assert.deepEqual(
    withOption([{ id: "a", value: true }, { id: "effort", value: "high" }], "effort", "low"),
    [{ id: "a", value: true }, { id: "effort", value: "low" }],
  );
});

test("promptCacheExpiry prefers the server's stated expiry", () => {
  const turn = {
    providerThreadId: "pt",
    tokenUsage: {
      updatedAt: "2026-10-25T10:00:30.000Z",
      promptCacheTtlMs: 300_000,
      promptCacheExpiresAt: "2026-10-25T10:05:00.000Z",
    },
  };
  assert.deepEqual(
    promptCacheExpiry({ turn, turns: [turn], providerThreads: [], runs: [] }),
    { expiresAt: Date.parse("2026-10-25T10:05:00.000Z"), estimated: false },
  );
});

test("promptCacheExpiry reuses the provider thread's last TTL for fully cached turns", () => {
  const older = {
    providerThreadId: "pt",
    tokenUsage: { updatedAt: "2026-10-25T09:00:00.000Z", promptCacheTtlMs: 3_600_000 },
  };
  const otherThread = {
    providerThreadId: "other",
    tokenUsage: { updatedAt: "2026-10-25T09:30:00.000Z", promptCacheTtlMs: 300_000 },
  };
  const turn = { providerThreadId: "pt", tokenUsage: { updatedAt: "2026-10-25T10:00:00.000Z" } };
  assert.deepEqual(
    promptCacheExpiry({ turn, turns: [older, otherThread, turn], providerThreads: [], runs: [] }),
    { expiresAt: Date.parse("2026-10-25T11:00:00.000Z"), estimated: true },
  );
});

test("promptCacheExpiry falls back to the configured TTL for the latest run's model", () => {
  const turn = { providerThreadId: "pt", tokenUsage: { updatedAt: "2026-10-25T10:00:00.000Z" } };
  const seen: unknown[] = [];
  const expiry = promptCacheExpiry({
    turn,
    turns: [turn],
    providerThreads: [{ id: "pt", driver: "codex", providerInstanceId: "codex-work" }],
    runs: [
      { providerThreadId: "pt", ordinal: 1, modelSelection: { model: "gpt-old" } },
      { providerThreadId: "pt", ordinal: 2, modelSelection: { model: "gpt-new" } },
    ],
    configuredTtl: (key) => {
      seen.push(key);
      return 600_000;
    },
  });
  assert.deepEqual(seen, [{ model: "gpt-new", instanceId: "codex-work", driver: "codex" }]);
  assert.deepEqual(expiry, { expiresAt: Date.parse("2026-10-25T10:10:00.000Z"), estimated: true });
});

test("promptCacheExpiry is unknown without usage or any TTL", () => {
  const turn = { providerThreadId: "pt", tokenUsage: { updatedAt: "2026-10-25T10:00:00.000Z" } };
  assert.equal(promptCacheExpiry({ turn, turns: [turn], providerThreads: [], runs: [] }), undefined);
  assert.equal(
    promptCacheExpiry({ turn: { providerThreadId: "pt" }, turns: [], providerThreads: [], runs: [] }),
    undefined,
  );
});

const switchConfig = {
  providers: [
    {
      instanceId: "claude",
      driver: "claude-code",
      displayName: "Claude",
      enabled: true,
      installed: true,
      models: [{ slug: "opus", name: "Opus" }, { slug: "sonnet", name: "Sonnet" }],
    },
    {
      instanceId: "fixed",
      driver: "acp",
      enabled: true,
      installed: true,
      requiresNewThreadForModelChange: true,
      models: [{ slug: "a", name: "A" }, { slug: "b", name: "B" }],
    },
    { instanceId: "off", driver: "codex", enabled: false, installed: true, models: [] },
  ],
} as const;

test("favoriteUnavailableReason names the missing provider, state or model", () => {
  assert.equal(favoriteUnavailableReason(switchConfig, { instanceId: "claude", model: "opus" }), undefined);
  assert.match(favoriteUnavailableReason(switchConfig, { instanceId: "nope", model: "x" }) ?? "", /no provider/);
  assert.match(favoriteUnavailableReason(switchConfig, { instanceId: "off", model: "x" }) ?? "", /disabled/);
  assert.match(favoriteUnavailableReason(switchConfig, { instanceId: "claude", model: "x" }) ?? "", /no model "x"/);
});

test("modelChangeBlockReason: provider switch needs handoff, fixed providers keep their model", () => {
  const block = (current: [string, string], next: [string, string], supportsProviderHandoff = true) =>
    modelChangeBlockReason({
      config: switchConfig,
      current: { instanceId: current[0], model: current[1] },
      next: { instanceId: next[0], model: next[1] },
      supportsProviderHandoff,
    });
  assert.equal(block(["claude", "opus"], ["claude", "sonnet"]), undefined);
  assert.equal(block(["claude", "opus"], ["fixed", "a"]), undefined);
  assert.match(block(["claude", "opus"], ["fixed", "a"], false) ?? "", /switch providers/);
  assert.match(block(["fixed", "a"], ["fixed", "b"]) ?? "", /change models/);
  assert.equal(block(["fixed", "a"], ["fixed", "a"]), undefined);
});

test("threadSupportsProviderHandoff follows the session capability, else the thread's history", () => {
  const thread = {
    id: "t1",
    activeProviderThreadId: "pt1",
    historyOrigin: undefined,
    modelSelection: { instanceId: "claude", model: "opus" },
  };
  const providerThread = (sessionId: string | null) => ({
    id: "pt1",
    appThreadId: "t1",
    providerSessionId: sessionId,
    providerInstanceId: "claude",
    nativeThreadRef: { id: "native" },
  });
  const session = (supports: boolean) => ({
    id: "s1",
    status: "ready",
    capabilities: { sessions: { supportsProviderSwitchingViaHandoff: supports } },
  });
  const check = (projection: object) => threadSupportsProviderHandoff(projection as never);
  assert.equal(check({ thread, runs: [], providerThreads: [], providerSessions: [] }), true);
  assert.equal(
    check({ thread, runs: [{ status: "completed" }], providerThreads: [providerThread("s1")], providerSessions: [session(false)] }),
    false,
  );
  assert.equal(
    check({ thread, runs: [{ status: "completed" }], providerThreads: [providerThread("s1")], providerSessions: [session(true)] }),
    true,
  );
  // Detached session: the native provider thread still carries the handoff.
  assert.equal(
    check({ thread, runs: [{ status: "completed" }], providerThreads: [providerThread(null)], providerSessions: [] }),
    true,
  );
  assert.equal(
    check({ thread, runs: [{ status: "running", providerThreadId: null }], providerThreads: [], providerSessions: [] }),
    false,
  );
  assert.equal(threadSupportsProviderHandoff(undefined), false);
});

test("pendingRequest returns the oldest answerable pending approval", () => {
  const request = (id: string, status: string, capability = "live") => ({
    id,
    status,
    responseCapability: capability === "live" ? { type: "live", providerSessionId: "s" } : { type: capability, reason: "gone" },
  });
  const approval = (requestId: string, ordinal: number, extra: Record<string, unknown> = {}) => ({
    type: "approval_request",
    requestId,
    ordinal,
    requestKind: "command",
    prompt: `cmd ${requestId}`,
    title: null,
    ...extra,
  });
  const projection = (requests: unknown[], items: unknown[]) =>
    ({ thread: { id: "t1" }, runtimeRequests: requests, turnItems: items }) as unknown as Parameters<
      typeof pendingRequest
    >[0];

  assert.equal(pendingRequest(undefined), undefined);
  assert.equal(pendingRequest(projection([request("r1", "resolved")], [approval("r1", 1)])), undefined);
  assert.equal(pendingRequest(projection([request("r1", "pending", "not_resumable")], [approval("r1", 1)])), undefined);

  const oldest = pendingRequest(
    projection(
      [request("r1", "pending"), request("r2", "pending")],
      [{ type: "assistant_message", ordinal: 0 }, approval("r2", 5), approval("r1", 3, { reason: "outside workspace" })],
    ),
  );
  assert.equal(oldest?.kind, "approval");
  if (oldest?.kind !== "approval") return;
  assert.equal(oldest.requestId, "r1");
  assert.equal(oldest?.title, "Run command");
  assert.equal(oldest?.detail, "cmd r1");
  assert.equal(oldest?.reason, "outside workspace");
  assert.deepEqual(oldest?.options.map((option) => option.decision), ["accept", "acceptForSession", "decline"]);

  const custom = pendingRequest(
    projection(
      [request("r3", "pending")],
      [approval("r3", 1, {
        requestKind: "file-change",
        fullAccessOverride: "ask_rule",
        options: [{ decision: "accept", label: "Apply" }, { decision: "cancel", label: "Stop", warning: "ends the turn" }],
      })],
    ),
  );
  if (custom?.kind !== "approval") return assert.fail("expected an approval");
  assert.equal(custom.title, "Edit file");
  assert.match(custom?.reason ?? "", /ask rules/);
  assert.deepEqual(custom?.options, [
    { decision: "accept", label: "Apply" },
    { decision: "cancel", label: "Stop", warning: "ends the turn" },
  ]);
});

test("listSubagents keeps viewable subagents, latest record per child, spawn order", () => {
  const at = (ms: number) => DateTime.makeUnsafe(ms);
  const base = {
    origin: "provider_native",
    title: null,
    prompt: "Look into\nthe export dialog",
    progress: undefined,
    completedAt: null,
    updatedAt: at(0),
  };
  const projection = {
    runs: [{ id: "r1", ordinal: 1 }, { id: "r2", ordinal: 2 }],
    subagents: [
      { ...base, childThreadId: "old", runId: "r1", status: "completed", startedAt: at(1), completedAt: at(5) },
      { ...base, childThreadId: "busy", runId: "r1", status: "running", startedAt: at(2), title: "Busy one", origin: "app_owned" },
      { ...base, childThreadId: null, runId: "r2", status: "running", startedAt: at(3) },
      { ...base, childThreadId: "new", runId: "r2", status: "running", startedAt: at(4) },
      { ...base, childThreadId: "new", runId: "r2", status: "interrupted", startedAt: at(4), completedAt: at(9) },
    ],
  } as never;
  const all = listSubagents(projection);
  assert.deepEqual(all.map((row) => [row.threadId, row.status]), [["old", "done"], ["busy", "running"], ["new", "stopped"]]);
  assert.equal(all[0]?.title, "Look into");
  assert.equal(all[1]?.title, "Busy one");
  assert.equal(all[2]?.completedAt, 9);
  assert.deepEqual(all.map((row) => row.canMessage), [false, true, false]);
  assert.deepEqual(listSubagents(projection, { recentOnly: true }).map((row) => row.threadId), ["busy", "new"]);
  assert.deepEqual(
    listSubagents(projection, { recentOnly: true, keep: "old" }).map((row) => row.threadId),
    ["old", "busy", "new"],
  );
  assert.deepEqual(listSubagents(undefined), []);
});

test("listSubagents names each subagent's model: child thread, launch selection, raw slug, else none", () => {
  const config = {
    providers: [{
      instanceId: "claude",
      displayName: "Claude",
      models: [
        { slug: "opus", name: "Opus", capabilities: null },
        {
          slug: "sonnet",
          name: "Sonnet",
          capabilities: {
            optionDescriptors: [
              { id: "effort", type: "select", options: [{ id: "low", label: "Low" }, { id: "high", label: "High", isDefault: true }] },
            ],
          },
        },
      ],
    }],
  } as never;
  const base = {
    origin: "provider_native",
    providerInstanceId: "claude",
    title: null,
    prompt: "x",
    runId: "r1",
    status: "running",
    model: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(0),
  };
  const projection = {
    runs: [{ id: "r1", ordinal: 1 }],
    subagents: [
      { ...base, startedAt: DateTime.makeUnsafe(1), childThreadId: "switched", origin: "app_owned", modelSelection: { instanceId: "claude", model: "opus" } },
      { ...base, startedAt: DateTime.makeUnsafe(2), childThreadId: "launched", modelSelection: { instanceId: "claude", model: "sonnet", options: [{ id: "effort", value: "low" }] } },
      { ...base, startedAt: DateTime.makeUnsafe(3), childThreadId: "slug", model: "sonnet" },
      { ...base, startedAt: DateTime.makeUnsafe(4), childThreadId: "inherits" },
    ],
  } as never;
  const rows = listSubagents(projection, {
    config,
    threadSelection: (id) => (id === "switched" ? { instanceId: "claude", model: "sonnet" } : undefined),
  });
  assert.deepEqual(
    rows.map((row) => [row.threadId, row.model, row.effort]),
    [
      ["switched", "Claude / Sonnet", undefined],
      ["launched", "Claude / Sonnet", "low"],
      ["slug", "Claude / Sonnet", undefined],
      ["inherits", undefined, undefined],
    ],
  );
  assert.equal(listSubagents(projection)[0]?.model, undefined);
});

test("pendingRequest covers secret cards, questions and link requests", () => {
  const base = (id: string, ordinal: number, extra: Record<string, unknown>) => ({
    id,
    threadId: "t1",
    ordinal,
    title: null,
    ...extra,
  });
  const secret = (id: string, ordinal: number, extra: Record<string, unknown> = {}) =>
    base(id, ordinal, { type: "secret_request", label: "npm token", reason: "publish", secretStatus: "pending", ...extra });
  const projection = (items: unknown[], requests: unknown[] = []) =>
    ({ thread: { id: "t1" }, runtimeRequests: requests, turnItems: items }) as unknown as Parameters<
      typeof pendingRequest
    >[0];

  const single = pendingRequest(
    projection([secret("s1", 2, { delivery: "file", url: "https://www.npmjs.com/settings/~/tokens", placeholder: "npm_..." })]),
  );
  assert.equal(single?.kind, "secret");
  if (single?.kind !== "secret") return;
  assert.equal(single.requestId, "s1");
  assert.equal(single.url, "https://www.npmjs.com/settings/~/tokens");
  assert.match(single.privacy, /private file this agent/);
  assert.deepEqual(single.inputs, [{ key: "", label: "npm token", placeholder: "npm_...", secret: true }]);

  // Answered, inherited (another thread's) and non-http links are not offered.
  assert.equal(pendingRequest(projection([secret("s1", 2, { secretStatus: "saved" })])), undefined);
  assert.equal(pendingRequest(projection([secret("s1", 2, { threadId: "parent" })])), undefined);
  const fields = pendingRequest(
    projection([
      secret("s2", 3, {
        url: "javascript:alert(1)",
        fields: [{ name: "user", label: "Email", secret: false }, { name: "pass", label: "Password" }],
      }),
    ]),
  );
  if (fields?.kind !== "secret") return assert.fail("expected a secret");
  assert.equal(fields.url, undefined);
  assert.match(fields.privacy, /^Stored securely/);
  assert.deepEqual(
    fields.inputs.map((input) => [input.key, input.secret]),
    [["user", false], ["pass", true]],
  );

  const question = base("q-item", 1, {
    type: "user_input_request",
    requestId: "q1",
    questions: [{ id: "x", header: "Pick", question: "Which?", options: [{ label: "A", description: "a" }] }],
  });
  const live = { id: "q1", status: "pending", responseCapability: { type: "live", providerSessionId: "s" } };
  const asked = pendingRequest(projection([secret("s1", 2), question], [live]));
  if (asked?.kind !== "question") return assert.fail("expected the older question");
  assert.equal(asked.requestId, "q1");
  assert.equal(asked.dismissible, false);
  assert.deepEqual(asked.questions[0]?.multiSelect, false);
  assert.deepEqual(asked.questions[0]?.allowCustomAnswer, true);

  const link = pendingRequest(
    projection([base("l1", 1, { type: "link_request", reason: "deploy", url: "https://vps", linkStatus: "pending" })]),
  );
  assert.equal(link?.kind, "unsupported");
});

test("side chat titles use up to five words of the first question", () => {
  assert.equal(sideChatTitle("  why\n  now? "), "why now?");
  assert.equal(sideChatTitle("how does this work exactly?"), "how does this work exactly?");
  assert.equal(sideChatTitle("how does this work with multiple threads?"), "how does this work with…");
  assert.equal(sideChatTitle("x".repeat(80)), "x".repeat(47) + "…");
  assert.equal(sideChatTitle("  "), "Side chat");
});

test("sideChatsOf lists a thread's live side chats, most recent first", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const thread = (id: string, updated: string, lineage: object, overrides: object = {}) => ({
    id,
    projectId: "p1",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: null,
    updatedAt: at(updated),
    lineage: { parentThreadId: "main", relationshipToParent: "fork" as const, rootThreadId: "main", ...lineage },
    ...overrides,
  });
  const threads = [
    thread("old", "2026-10-01T00:00:00.000Z", { sideChat: true }),
    thread("new", "2026-10-03T00:00:00.000Z", { sideChat: true }),
    thread("fork", "2026-10-04T00:00:00.000Z", {}),
    thread("other", "2026-10-04T00:00:00.000Z", { sideChat: true, parentThreadId: "else" }),
    thread("gone", "2026-10-05T00:00:00.000Z", { sideChat: true }, { deletedAt: at("2026-10-06T00:00:00.000Z") }),
  ];
  const listed = sideChatsOf(threads as never[], "main") as { id: string }[];
  assert.deepEqual(listed.map((t) => t.id), ["new", "old"]);
});

test("skillsForWorkspace prefers the workspace snapshot and filters skills", async () => {
  const { skillsForWorkspace } = await import("./logic.js");
  const skill = (name: string, extra: Record<string, unknown> = {}) => ({ name, enabled: true, ...extra });
  const providers = [
    {
      instanceId: "claude",
      skills: [skill("machine")],
      workspaceSnapshots: [
        {
          cwd: "/repo",
          skills: [
            skill("deploy", { shortDescription: "Ship  it", description: "long" }),
            skill("Deploy"),
            skill("off", { enabled: false }),
            skill("agent-only", { userInvocable: false }),
          ],
        },
      ],
    },
  ];
  assert.deepEqual(skillsForWorkspace(providers, "claude", "/repo"), {
    skills: [{ name: "deploy", description: "Ship it" }],
    pending: false,
  });
  assert.deepEqual(skillsForWorkspace([{ instanceId: "claude", skills: [skill("machine")] }], "claude", "/repo"), {
    skills: [{ name: "machine" }],
    pending: true,
  });
  assert.deepEqual(skillsForWorkspace(providers, "codex", "/repo"), { skills: [], pending: false });
});

test("threadGoal reads the active provider thread's goal", () => {
  const goal = { objective: "ship it", status: "active" } as const;
  const projection = (active: string | null) =>
    ({
      thread: { activeProviderThreadId: active },
      providerThreads: [
        { id: "old", goal: { objective: "stale", status: "complete" } },
        { id: "current", goal },
        { id: "none" },
      ],
    }) as unknown as Parameters<typeof threadGoal>[0];
  assert.deepEqual(threadGoal(projection("current")), goal);
  assert.equal(threadGoal(projection("none")), undefined);
  assert.equal(threadGoal(projection(null)), undefined);
  assert.equal(threadGoal(undefined), undefined);
});

test("supportsNativeGoals follows the driver, else the provider session", () => {
  const sessions = (supports: boolean | undefined) =>
    ({
      providerSessions: [
        { providerInstanceId: "oc", capabilities: { turns: { supportsNativeGoals: supports } } },
      ],
    }) as unknown as Parameters<typeof supportsNativeGoals>[2];
  assert.equal(supportsNativeGoals("codex", "codex", undefined), true);
  assert.equal(supportsNativeGoals("claudeAgent", "claude", undefined), true);
  assert.equal(supportsNativeGoals("cursor", "cursor", sessions(true)), false);
  assert.equal(supportsNativeGoals("opencode", "oc", undefined), false);
  assert.equal(supportsNativeGoals("opencode", "oc", sessions(true)), true);
  assert.equal(supportsNativeGoals("opencode", "oc", sessions(false)), false);
  assert.equal(supportsNativeGoals("opencode", "other", sessions(true)), false);
});

test("offeredPromptSuggestion: only for the latest completed run", () => {
  const run = (id: string, status: string, startedAt: unknown = "t") => ({ id, status, startedAt });
  const suggestion = { runId: "r2", text: "run the tests" };
  assert.equal(offeredPromptSuggestion(suggestion, [run("r1", "completed"), run("r2", "completed")]), "run the tests");
  assert.equal(offeredPromptSuggestion(suggestion, [run("r2", "completed"), run("r3", "running")]), undefined);
  assert.equal(offeredPromptSuggestion(suggestion, [run("r2", "failed")]), undefined);
  assert.equal(offeredPromptSuggestion(null, [run("r2", "completed")]), undefined);
  assert.equal(offeredPromptSuggestion(suggestion, undefined), undefined);
  // A queued run withdrawn before it started leaves the previous run's suggestion.
  assert.equal(
    offeredPromptSuggestion(suggestion, [run("r2", "completed"), run("r3", "cancelled", null)]),
    "run the tests",
  );
});
