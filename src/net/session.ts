import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import {
  CommandId,
  MessageId,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  TurnItemId,
  ThreadId,
  isProviderNativeSubagentThread,
  type OrchestrationProjectShell,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type RunId,
} from "../../vendor/t3code/contracts/index.js";
import { applyOrchestrationV2ProjectionEvent } from "../../vendor/t3code/client-runtime/orchestrationV2Projection.js";
import {
  applyShellStreamEvent,
  mergeShellSnapshotProjects,
} from "../../vendor/t3code/client-runtime/shellReducer.js";
import {
  ACTIVE_RUN_STATUSES,
  deriveThreadState,
  listSubagents,
  summarizeBackgroundWork,
  supportsNativeGoals,
  threadGoal,
  favoriteUnavailableReason,
  findProjectForWorkspace,
  findThreadById,
  modelChangeBlockReason,
  modelLabel,
  normalizeWorkspacePath,
  pendingRequest,
  promptCacheExpiry,
  resolveEffort,
  resolveModel,
  runtimeModeFor,
  threadActivityMs,
  sideChatsOf,
  sideChatTitle,
  skillsForWorkspace,
  threadsForProject,
  threadSupportsProviderHandoff,
  truncateThreadTitle,
  withOption,
  type SelectionInput,
  planVisit,
  offeredPromptSuggestion,
} from "./logic.js";
import { trackBrowserTabs } from "./browserTabs.js";
import { TuiRpcGroup, type TuiServerConfig } from "./rpc.js";
import { PersistChatAttachmentsResult } from "../../vendor/t3code/contracts/chatAttachment.js";
import type {
  ConnectOptions,
  UsageSnapshot,
  Favorite,
  ModelCandidate,
  ModelChoice,
  NetEvents,
  PermissionMode,
  PromptImage,
  Session,
} from "./types.js";
import { captureHtmlRender } from "./htmlCapture.js";
import { htmlRenderFromTurnItem, sentMessageFromTurnItem, turnItemToWorkLogLine } from "./worklog.js";

export function usageWindow(days: number, now = new Date()) {
  const localDay = (date: Date) => new Intl.DateTimeFormat("sv-SE").format(date);
  const start = new Date(now);
  start.setDate(start.getDate() - days + 1);
  return {
    sinceDay: localDay(start),
    untilDay: localDay(now),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    awaitRefresh: true,
  };
}

const CREDENTIAL_ERROR =
  "credential expired/invalid — run: t3 auth session issue --token-only > ~/.config/t3code-tui/token";

type Dispatch = (command: OrchestrationV2Command) => Promise<unknown>;

interface Commands {
  getUsage: (days: number) => Promise<UsageSnapshot>;
  dispatch: Dispatch;
  launchThread: (input: LaunchThreadInput) => Promise<unknown>;
  createProject: (input: CreateProjectInput) => Promise<unknown>;
  persistAttachments: (input: PersistAttachmentsInput) => Promise<PersistAttachmentsResult>;
  attachmentUrl: (attachmentId: string) => Promise<string>;
  answerSecret: (input: SecretRequestAnswerInput) => Promise<void>;
  refreshProviders: (input: RefreshProvidersInput) => Promise<RefreshProvidersResult>;
}

type RefreshProvidersInput = Parameters<
  RpcClient.FromGroup<typeof TuiRpcGroup>["server.refreshProviders"]
>[0];
type RefreshProvidersResult = Effect.Success<
  ReturnType<RpcClient.FromGroup<typeof TuiRpcGroup>["server.refreshProviders"]>
>;

/** How long a loaded skill list counts as current (upstream PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS). */
const SKILLS_TTL_MS = 5 * 60_000;
/** A workspace whose scan is still running is asked again this often, a few times. */
const SKILLS_PENDING_RETRY_MS = 3_000;
const SKILLS_PENDING_ATTEMPTS = 3;

type LaunchThreadInput = Parameters<
  RpcClient.FromGroup<typeof TuiRpcGroup>["orchestration.launchThread"]
>[0];
type CreateProjectInput = Parameters<RpcClient.FromGroup<typeof TuiRpcGroup>["projects.mutate"]>[0];
type PersistAttachmentsInput = Parameters<
  RpcClient.FromGroup<typeof TuiRpcGroup>["assets.persistChatAttachments"]
>[0];
type PersistAttachmentsResult = typeof PersistChatAttachmentsResult.Type;
type SecretRequestAnswerInput = Parameters<
  RpcClient.FromGroup<typeof TuiRpcGroup>["secrets.answerRequest"]
>[0];

/** The protocol has no CLI source; "web" is the generic user-facing client. */
const CREATION_SOURCE = "web" as const;

function sameModel(
  a: { readonly instanceId: string; readonly model: string },
  b: { readonly instanceId: string; readonly model: string },
): boolean {
  return a.instanceId === b.instanceId && a.model === b.model;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null) {
    const value = error as { message?: unknown; cause?: unknown; error?: unknown };
    if (typeof value.message === "string") return value.message;
    if (value.cause !== undefined) return errorMessage(value.cause);
    if (value.error !== undefined) return errorMessage(value.error);
  }
  return String(error);
}

/** Retry interval while the server has never been reached (startup). */
export const STARTUP_RETRY_MS = 3_000;

/** Resolves after `ms`, or early when `signal` aborts. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function isUnreachable(error: unknown): boolean {
  const text = errorMessage(error).toLowerCase();
  return (
    text.includes("econnrefused") ||
    text.includes("connection refused") ||
    text.includes("fetch failed") ||
    text.includes("websocket") ||
    text.includes("socketerror")
  );
}

/**
 * Only known server errors pass their message through (upstream
 * secretRequestFailureMessage): a transport or encoding failure could
 * otherwise echo the typed value.
 */
function secretFailureMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error._tag === "SecretRequestError" || error._tag === "EnvironmentAuthorizationError") &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return "Could not answer the secret request. Try again.";
}

async function socketUrl(serverUrl: string, token: string, signal?: AbortSignal): Promise<string> {
  const ticketUrl = new URL("/api/auth/websocket-ticket", serverUrl);
  const response = await fetch(ticketUrl, {
    method: "POST",
    ...(signal ? { signal } : {}),
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 401 || response.status === 403) throw new Error(CREDENTIAL_ERROR);
  if (!response.ok) throw new Error(`websocket ticket request failed (${response.status})`);
  const body = (await response.json()) as { ticket?: unknown };
  if (typeof body.ticket !== "string" || body.ticket.length === 0) {
    throw new Error("websocket ticket response did not contain a ticket");
  }
  const url = new URL(serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("wsTicket", body.ticket);
  // V2 servers reject the /ws upgrade (426) unless the client declares the protocol.
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  return url.toString();
}

/** Noninteractive close-dialog helper. Exit success only after dispatch is acknowledged. */
export async function settleThread(serverUrl: string, token: string, id: string): Promise<void> {
  const signal = AbortSignal.timeout(15000);
  const url = await socketUrl(serverUrl, token, signal);
  const program = Effect.gen(function* () {
    const client = yield* RpcClient.make(TuiRpcGroup);
    yield* client["orchestration.dispatchCommand"]({
      type: "thread.settle", commandId: CommandId.make(randomUUID()), threadId: ThreadId.make(id),
    });
  }).pipe(Effect.scoped, Effect.provide(protocolLayer(url)));
  await Effect.runPromise(program, { signal });
}

function protocolLayer(url: string) {
  return Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(url, { openTimeout: "15 seconds" }).pipe(
          Layer.provide(Socket.layerWebSocketConstructorGlobal),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );
}

export async function connect(opts: ConnectOptions, events: NetEvents): Promise<Session> {
  const cwdCandidates = [normalizeWorkspacePath(opts.cwd)];
  try {
    cwdCandidates.push(normalizeWorkspacePath(await realpath(opts.cwd)));
  } catch {
    // project.create can create a missing workspace root; the lexical path remains usable.
  }

  let closed = false;
  let everConnected = false;
  let currentAbort: AbortController | undefined;
  let activeCommands: Commands | undefined;
  let activeSubscribeThread: ((id: ThreadId) => void) | undefined;
  let watchTabs: ((id?: ThreadId) => void) | undefined;
  let activeThreadFiber: Fiber.Fiber<void, unknown> | undefined;
  /** The server's predicted next prompt for the thread (unpersisted, upstream "Suggest next prompt"). */
  let suggestionFiber: Fiber.Fiber<void, unknown> | undefined;
  let suggestion: { readonly runId: string; readonly text: string } | null = null;
  let lastSuggestion: string | undefined;
  let shellSnapshot: OrchestrationV2ShellSnapshot | undefined;
  let projection: OrchestrationV2ThreadProjection | undefined;
  let project: OrchestrationProjectShell | undefined;
  let threadId: ThreadId | undefined;
  let shellSequence: number | undefined;
  let threadSequence: number | undefined;
  let config: TuiServerConfig | undefined;
  let generation = 0;
  let lastStateKey: string | undefined;
  let lastBackgroundWork: string | undefined;
  let lastGoalKey: string | undefined;
  let lastTitle: string | undefined;
  let lastModelKey: string | undefined;
  /** Kind and id of the pending request last shown; "" when none. */
  let lastRequestKey = "";
  /** User-chosen effort not yet stored on the thread; cleared once the server echoes it. */
  let effortOverride = opts.effort;
  /** Model a draft launches with: the configured one, a `/model` pick, or the one /new left. */
  let draftChoice: ModelChoice | undefined = opts.modelChoice;
  /** What a fresh thread falls back to: the configured default, or a `/default-model` pick. */
  let defaultChoice: ModelChoice | undefined = opts.modelChoice;
  let defaultEffort: string | undefined = opts.effort;
  /** A `/default-model` pick the next /new starts with, over the model last used here. */
  let defaultPicked = false;
  /** `/model` pick for an existing thread, sent with the next prompt; cleared once echoed. */
  let modelOverride: { readonly instanceId: string; readonly model: string } | undefined;
  /** `/permission` pick for drafts; kept across /new like a session preference. */
  let draftPermissionMode: PermissionMode | undefined;
  /** Visit tracking for the shown thread (planVisit); reset on a thread change. */
  let visitThread: ThreadId | undefined;
  let visitDispatched: number | undefined;
  let visitDispatchAt = 0;
  let visitTimer: ReturnType<typeof setTimeout> | undefined;
  /** Subagent child thread shown in place of the thread's transcript; undefined = the thread. */
  let viewId: ThreadId | undefined;
  let viewProjection: OrchestrationV2ThreadProjection | undefined;
  let viewSequence: number | undefined;
  let viewFiber: Fiber.Fiber<void, unknown> | undefined;
  let activeSubscribeView: ((id: ThreadId) => void) | undefined;
  const viewRenderedUsers = new Set<string>();
  /** Side chat shown in the side window; `lastSideId` outlives closing it, so `/side` reopens it. */
  let sideId: ThreadId | undefined;
  let lastSideId: ThreadId | undefined;
  let sideProjection: OrchestrationV2ThreadProjection | undefined;
  let sideSequence: number | undefined;
  let sideFiber: Fiber.Fiber<void, unknown> | undefined;
  let activeSubscribeSide: ((id: ThreadId) => void) | undefined;
  const sideRenderedUsers = new Set<string>();
  /** Prompts the side window already shows; their echo is skipped. */
  const sideOwnMessageIds = new Set<string>();
  let lastSideRunKey: string | undefined;
  let lastSideRequestKey = "";
  let lastSubagentsKey = "[]";
  const ownMessageIds = new Set<string>();
  /** Provider + workspace the skill list belongs to, and its loading state. */
  let skillsKey: string | undefined;
  let skillsLoadedAt = 0;
  let skillsAttempts = 0;
  let skillsInFlight: string | undefined;
  let skillsTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSkillsJson: string | undefined;
  const renderedUserMessages = new Set<string>();
  const shellListeners = new Set<() => void>();
  let commandTail = Promise.resolve();

  let readyResolve!: () => void;
  let readyReject!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const notifyShell = () => {
    for (const listener of [...shellListeners]) listener();
  };

  const waitForProject = (timeoutMs: number): Promise<OrchestrationProjectShell | undefined> =>
    new Promise((resolve) => {
      const inspect = () => {
        const winner = shellSnapshot
          ? findProjectForWorkspace(shellSnapshot.projects, cwdCandidates)
          : undefined;
        if (winner) finish(winner);
      };
      const timer = setTimeout(() => finish(undefined), timeoutMs);
      const finish = (value: OrchestrationProjectShell | undefined) => {
        clearTimeout(timer);
        shellListeners.delete(inspect);
        resolve(value);
      };
      shellListeners.add(inspect);
      inspect();
    });

  const shellThread = () =>
    threadId === undefined ? undefined : shellSnapshot?.threads.find((item) => item.id === threadId);

  /** Model the next prompt uses: the thread's, or what a draft would launch with. */
  const currentSelection = (): SelectionInput | undefined => {
    if (threadId !== undefined) {
      // A new model starts from its own defaults; the pending effort rides on top.
      return modelOverride ?? shellThread()?.modelSelection;
    }
    // Before the project is known the project default can't be applied yet.
    if (!config || (!project && !opts.readOnly)) return undefined;
    const resolved = resolveModel(draftChoice, project?.defaultModelSelection, config);
    if (!resolved) return undefined;
    const fromProject = !draftChoice ? project?.defaultModelSelection?.options : undefined;
    return { instanceId: resolved.instanceId, model: resolved.model, options: fromProject };
  };

  const currentEffort = (selection: SelectionInput | undefined) =>
    config && selection ? resolveEffort(config, selection, effortOverride) : undefined;

  /** Where the thread's agent runs: its worktree, else the project root. */
  const skillsCwd = (): string | undefined => {
    const worktree = shellThread()?.worktreePath;
    if (worktree) return normalizeWorkspacePath(worktree);
    return project ? normalizeWorkspacePath(project.workspaceRoot) : undefined;
  };

  /**
   * Load the skills of the current provider in the thread's workspace when
   * either changed or the list went stale. The server scans a workspace on
   * first ask, so a pending reply is asked again shortly.
   */
  const syncSkills = () => {
    const commands = activeCommands;
    const selection = currentSelection();
    const cwd = skillsCwd();
    if (!events.onSkills || closed || !commands || !selection || !cwd) return;
    const { instanceId } = selection;
    const key = `${instanceId}\u001f${cwd}`;
    if (key === skillsKey) {
      const current = Date.now() - skillsLoadedAt < SKILLS_TTL_MS;
      if (skillsInFlight === key || skillsTimer !== undefined || current) return;
    } else {
      skillsKey = key;
      skillsAttempts = 0;
      skillsLoadedAt = 0;
      if (skillsTimer !== undefined) clearTimeout(skillsTimer);
      skillsTimer = undefined;
    }
    skillsInFlight = key;
    commands
      .refreshProviders({ instanceId, cwd, workspaceSnapshotsOnDemand: true })
      .then((reply) => {
        if (skillsKey !== key || closed) return;
        const { skills, pending } = skillsForWorkspace(reply.providers, instanceId, cwd);
        const json = JSON.stringify(skills);
        if (json !== lastSkillsJson) {
          lastSkillsJson = json;
          events.onSkills?.(skills);
        }
        skillsLoadedAt = Date.now();
        if (pending && ++skillsAttempts < SKILLS_PENDING_ATTEMPTS) {
          skillsTimer = setTimeout(() => {
            skillsTimer = undefined;
            skillsLoadedAt = 0;
            syncSkills();
          }, SKILLS_PENDING_RETRY_MS);
        }
      })
      // Older servers or a failed scan: completion just offers no skills; try again later.
      .catch(() => {
        if (skillsKey === key) skillsLoadedAt = Date.now();
      })
      .finally(() => {
        if (skillsInFlight === key) skillsInFlight = undefined;
      });
  };

  const emitModel = () => {
    const stored = shellThread()?.modelSelection;
    if (modelOverride && stored && sameModel(stored, modelOverride)) modelOverride = undefined;
    syncSkills();
    emitGoal();
    const selection = currentSelection();
    if (!config || !selection) return;
    const effort = currentEffort(selection);
    if (effortOverride !== undefined) {
      if (!effort) {
        events.onNote(`effort ${effortOverride} ignored — model has no effort setting`);
        effortOverride = undefined;
      } else if (effort.value !== effortOverride) {
        events.onNote(`effort ${effortOverride} not available — choices: ${effort.choices.join(", ")}`);
        effortOverride = undefined;
      } else if (threadId !== undefined && effort.stated === effortOverride) {
        effortOverride = undefined;
      }
    }
    const label = modelLabel(config, selection.instanceId, selection.model);
    const key = [label, effort?.value].join("\u001f");
    if (key === lastModelKey) return;
    lastModelKey = key;
    events.onModel(label, effort);
  };

  /**
   * Mark the shown thread read on the server while the user looks at it, so
   * the inbox (t3code, herdr's thread panel via tkd) stops calling it unread.
   */
  const trackVisit = () => {
    if (visitTimer !== undefined) {
      clearTimeout(visitTimer);
      visitTimer = undefined;
    }
    if (opts.readOnly || closed || !(opts.viewing?.() ?? true)) return;
    const shell = shellThread();
    const commands = activeCommands;
    if (!shell || !commands) return;
    if (shell.id !== visitThread) {
      visitThread = shell.id;
      visitDispatched = undefined;
      visitDispatchAt = 0;
    }
    const now = Date.now();
    const plan = planVisit(shell, { lastDispatched: visitDispatched, lastDispatchAt: visitDispatchAt, now });
    if (plan.kind === "later") {
      visitTimer = setTimeout(trackVisit, plan.delayMs);
      return;
    }
    if (plan.kind === "none") return;
    const target = shell.id;
    visitDispatched = Date.parse(plan.visitedAt);
    visitDispatchAt = now;
    commands
      .dispatch({
        type: "thread.visit",
        commandId: CommandId.make(randomUUID()),
        threadId: target,
        visitedAt: plan.visitedAt,
      })
      // Not worth a transcript error: the next shell update tries again.
      .catch(() => {
        if (visitThread === target) visitDispatched = undefined;
      });
  };

  let lastSideStatus = "";
  const emitSideStatus = () => {
    if (!events.onSideStatus || !threadId || !config) return;
    let running = 0;
    let blocked = 0;
    let last;
    for (const thread of sideChatsOf(shellSnapshot?.threads ?? [], threadId)) {
      if (thread.id === lastSideId) {
        last = toCandidate(thread, config);
        continue;
      }
      const { state } = deriveThreadState(thread);
      if (state === "running") running++;
      if (state === "blocked") blocked++;
    }
    const key = JSON.stringify([last, running, blocked]);
    if (key === lastSideStatus) return;
    lastSideStatus = key;
    events.onSideStatus(last, running, blocked);
  };

  const emitShellState = () => {
    emitSideStatus();
    emitModel();
    // A child thread may have switched models; its row shows the current one.
    emitSubagents();
    const shell = shellThread();
    if (!shell) return;
    trackVisit();
    emitBackgroundWork(summarizeBackgroundWork(shell.pendingBackgroundTasks ?? []));
    const derived = deriveThreadState(shell);
    // Shell deltas arrive for every thread in the environment; only report changes.
    const key = [derived.state, derived.detail, derived.runningSince, derived.waitingOn].join("\u001f");
    if (key === lastStateKey) return;
    lastStateKey = key;
    events.onState(derived.state, derived.detail, derived.runningSince, derived.waitingOn);
  };

  const emitGoal = () => {
    const goal = threadGoal(projection);
    const selection = currentSelection();
    const driver = selection && config?.providers.find((item) => item.instanceId === selection.instanceId)?.driver;
    const supported = selection !== undefined && supportsNativeGoals(driver, selection.instanceId, projection);
    const key = JSON.stringify([goal ?? null, supported]);
    if (key === lastGoalKey) return;
    lastGoalKey = key;
    events.onGoal(goal, supported);
  };

  const emitBackgroundWork = (summary: string | undefined) => {
    if (summary === lastBackgroundWork) return;
    lastBackgroundWork = summary;
    events.onBackgroundWork(summary);
  };

  const emitPendingRequest = () => {
    const request = pendingRequest(projection);
    const key = request ? `${request.kind}:${request.requestId}` : "";
    if (key === lastRequestKey) return;
    lastRequestKey = key;
    events.onPendingRequest(request);
  };

  const emitSubagents = () => {
    const rows = listSubagents(projection, {
      recentOnly: true,
      ...(viewId ? { keep: viewId } : {}),
      ...(config ? { config } : {}),
      threadSelection: (id) => shellSnapshot?.threads.find((item) => item.id === id)?.modelSelection,
    });
    const key = JSON.stringify(rows);
    if (key === lastSubagentsKey) return;
    lastSubagentsKey = key;
    events.onSubagents(rows);
  };

  /** Drop the subagent view (its subscription and state); the thread's own stays. */
  const stopView = () => {
    viewFiber?.interruptUnsafe();
    viewFiber = undefined;
    viewId = undefined;
    viewProjection = undefined;
    viewSequence = undefined;
    viewRenderedUsers.clear();
  };

  /** Stop following the side chat; it keeps running server-side. */
  const stopSide = () => {
    sideFiber?.interruptUnsafe();
    sideFiber = undefined;
    sideId = undefined;
    sideProjection = undefined;
    sideSequence = undefined;
    sideRenderedUsers.clear();
    sideOwnMessageIds.clear();
    lastSideRunKey = undefined;
    lastSideRequestKey = "";
  };

  /** Forget everything about the current thread (before switching or drafting). */
  const resetThreadState = () => {
    stopView();
    stopSide();
    lastSideId = undefined;
    lastSideStatus = "";
    events.onSideStatus?.(undefined, 0, 0);
    watchTabs?.();
    activeThreadFiber?.interruptUnsafe();
    activeThreadFiber = undefined;
    stopSuggestion();
    projection = undefined;
    threadSequence = undefined;
    ownMessageIds.clear();
    renderedUserMessages.clear();
    lastStateKey = undefined;
    emitBackgroundWork(undefined);
    emitGoal();
    lastTitle = undefined;
    lastModelKey = undefined;
    effortOverride = undefined;
    modelOverride = undefined;
    emitPendingRequest();
    emitSubagents();
  };

  /** Effort to use with `next`: the favorite's, else the current one if `next` offers it. */
  const effortFor = (favorite: Favorite, next: SelectionInput): string | undefined => {
    if (favorite.effort !== undefined || !config) return favorite.effort;
    const current = currentEffort(currentSelection())?.value;
    if (current === undefined) return undefined;
    return resolveEffort(config, next, current)?.value === current ? current : undefined;
  };

  const favoriteLabel = (favorite: Favorite, serverConfig: TuiServerConfig) =>
    favorite.label ?? modelLabel(serverConfig, favorite.instanceId, favorite.model);

  const modelCandidates = (favorites: readonly Favorite[]): ModelCandidate[] => {
    if (!config) return [];
    const serverConfig = config;
    const selection = currentSelection();
    const effort = currentEffort(selection)?.value;
    const stored = shellThread()?.modelSelection;
    const started = threadId !== undefined && (projection?.runs.length ?? 1) > 0;
    const supportsProviderHandoff = threadSupportsProviderHandoff(projection);
    return favorites.map((favorite) => {
      const unavailable = favoriteUnavailableReason(serverConfig, favorite);
      const needsNewThread =
        !unavailable && started && stored
          ? modelChangeBlockReason({
              config: serverConfig,
              current: stored,
              next: favorite,
              supportsProviderHandoff,
            })
          : undefined;
      return {
        favorite,
        label: favoriteLabel(favorite, serverConfig),
        effort: favorite.effort,
        current:
          selection !== undefined &&
          sameModel(selection, favorite) &&
          (favorite.effort === undefined || favorite.effort === effort),
        ...(unavailable ? { unavailable } : {}),
        ...(needsNewThread ? { needsNewThread } : {}),
      };
    });
  };

  const toCandidate = (thread: OrchestrationV2ThreadShell, serverConfig: TuiServerConfig) => ({
    id: thread.id,
    title: thread.title,
    activeAt: threadActivityMs(thread),
    state: deriveThreadState(thread).state,
    model: modelLabel(serverConfig, thread.modelSelection.instanceId, thread.modelSelection.model),
    settled: thread.settledOverride === "settled",
  });

  const emitTitle = (title: string) => {
    if (title === lastTitle) return;
    lastTitle = title;
    events.onTitle(title);
  };

  const handleShellItem = (item: OrchestrationV2ShellStreamItem) => {
    // snapshot-required only answers subscribers that set httpSnapshotFallback; we never do.
    if (item.kind === "synchronized" || item.kind === "snapshot-required") return;
    if (item.kind === "snapshot") {
      shellSnapshot = mergeShellSnapshotProjects(
        shellSnapshot,
        item.snapshot,
        item.resolvedRepositoryIdentityRoots
          ? { resolvedRepositoryIdentityRoots: item.resolvedRepositoryIdentityRoots }
          : undefined,
      );
    } else {
      if (!shellSnapshot) return;
      shellSnapshot = applyShellStreamEvent(shellSnapshot, item);
    }
    shellSequence = shellSnapshot.snapshotSequence;
    notifyShell();
    emitShellState();
  };

  /**
   * Usage of the shown thread: the main one, or the viewed subagent's child thread
   * (`view`). A subagent shows no cache countdown; it would read as the main thread's.
   */
  const latestUsageTurn = (source: OrchestrationV2ThreadProjection) => {
    let latest: OrchestrationV2ProviderTurn | undefined;
    for (const turn of source.providerTurns) {
      const updatedAt = turn.tokenUsage?.updatedAt;
      if (updatedAt && (!latest || updatedAt > latest.tokenUsage!.updatedAt)) latest = turn;
    }
    return latest;
  };

  const emitContextWindow = (turn: OrchestrationV2ProviderTurn | undefined, view = false) => {
    const usage = turn?.tokenUsage;
    if (!turn || !usage) return;
    events.onContextWindow(usage.usedTokens, usage.maxTokens ?? undefined);
    if (view) {
      events.onPromptCache(undefined, true);
      return;
    }
    const expiry =
      projection &&
      promptCacheExpiry({
        turn,
        turns: projection.providerTurns,
        providerThreads: projection.providerThreads,
        runs: projection.runs,
        configuredTtl: opts.promptCacheTtl,
      });
    events.onPromptCache(expiry?.expiresAt, expiry?.estimated ?? true);
  };

  const loadAttachmentText = async (attachmentId: string): Promise<string> => {
    if (!activeCommands) throw new Error("not connected");
    const url = await activeCommands.attachmentUrl(attachmentId);
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`page download failed (${response.status})`);
    return response.text();
  };

  /**
   * Render (or update in place) one timeline row. Idempotent per item.
   * `live` is false while replaying a snapshot, whose reasoning is history.
   * `view` marks rows of the viewed subagent rather than of the thread.
   */
  const renderTurnItem = (item: OrchestrationV2TurnItem, live: boolean, view = false) => {
    // Nested rows (e.g. a subagent's own tool calls) stay behind their parent line.
    if (item.parentItemId !== null) return;
    switch (item.type) {
      case "user_message": {
        const rendered = view ? viewRenderedUsers : renderedUserMessages;
        if (rendered.has(item.messageId)) return;
        rendered.add(item.messageId);
        if (!ownMessageIds.delete(item.messageId)) events.onUserMessage(item.messageId, item.text);
        return;
      }
      case "assistant_message":
        // Items carry the full text so far; the UI replaces rather than appends.
        if (item.text.length > 0) events.onAssistantMessage(item.messageId, item.text, false);
        return;
      case "reasoning":
        if (live) events.onReasoning(item.id, item.text);
        return;
      default: {
        // send_to_user text reads as the agent's own words, like upstream's web UI.
        const sent = sentMessageFromTurnItem(item);
        if (sent === "pending") return;
        if (sent) {
          events.onAssistantMessage(item.id, sent, false);
          return;
        }
        const html = events.onHtmlRender && htmlRenderFromTurnItem(item);
        if (html === "pending") return;
        if (html) {
          events.onHtmlRender?.(item.id, {
            title: html.title,
            capture: (width) =>
              captureHtmlRender(html.attachmentId, width, () => loadAttachmentText(html.attachmentId)),
          });
          return;
        }
        const workLogLine = turnItemToWorkLogLine(item);
        if (workLogLine) {
          events.onActivity(
            workLogLine.key,
            workLogLine.line,
            workLogLine.tone,
            workLogLine.body,
            workLogLine.group,
          );
        }
      }
    }
  };

  /** Offer the suggestion only while the run that produced it is the latest, completed one. */
  const emitSuggestion = () => {
    const text = offeredPromptSuggestion(suggestion, projection?.runs);
    if (text === lastSuggestion) return;
    lastSuggestion = text;
    events.onPromptSuggestion?.(text);
  };

  const stopSuggestion = () => {
    suggestionFiber?.interruptUnsafe();
    suggestionFiber = undefined;
    suggestion = null;
    emitSuggestion();
  };

  const handleThreadItem = (item: OrchestrationV2ThreadStreamItem) => {
    if (item.kind === "synchronized") return;
    if (item.kind === "unknown-event") {
      threadSequence = Math.max(threadSequence ?? 0, item.sequence);
      return;
    }
    if (item.kind === "snapshot") {
      projection = item.projection;
      threadSequence = item.snapshotSequence;
      emitTitle(projection.thread.title);
      // While a subagent is viewed, the thread's rows wait; leaving the view replays them.
      if (viewId === undefined) {
        replayThread();
        emitContextWindow(latestUsageTurn(projection));
      }
      emitPendingRequest();
      emitSubagents();
      emitGoal();
      emitSuggestion();
      return;
    }
    if (threadSequence !== undefined && item.sequence <= threadSequence) return;
    threadSequence = item.sequence;
    const event = item.event;
    const next = applyOrchestrationV2ProjectionEvent(projection ?? null, event);
    if (!next) return;
    projection = next;
    if (event.type === "turn-item.updated") {
      const visible = next.visibleTurnItems.some((row) => row.sourceItemId === event.payload.id);
      if (visible && viewId === undefined) renderTurnItem(event.payload, true);
    } else if (event.type === "provider-turn.updated" && viewId === undefined) {
      emitContextWindow(next.providerTurns.find((turn) => turn.id === event.payload.id));
    }
    emitTitle(next.thread.title);
    if (event.type === "runtime-request.updated" || event.type === "turn-item.updated") emitPendingRequest();
    if (event.type === "subagent.updated" || event.type.startsWith("run.")) emitSubagents();
    // The goal moves with provider-thread updates and the thread's active provider thread.
    emitGoal();
    if (event.type.startsWith("run.")) emitSuggestion();
  };

  /** Render the thread's rows from its projection (snapshot, or back from a subagent view). */
  function replayThread(): void {
    if (!projection) return;
    const rows = [...projection.visibleTurnItems].sort((a, b) => a.position - b.position);
    for (const row of rows) renderTurnItem(row.item, false);
  }

  /** The viewed subagent's stream: rendered like the thread's, but nothing else of it applies. */
  const handleViewItem = (item: OrchestrationV2ThreadStreamItem) => {
    if (item.kind === "synchronized") return;
    if (item.kind === "unknown-event") {
      viewSequence = Math.max(viewSequence ?? 0, item.sequence);
      return;
    }
    if (item.kind === "snapshot") {
      viewProjection = item.projection;
      viewSequence = item.snapshotSequence;
      const rows = [...viewProjection.visibleTurnItems].sort((a, b) => a.position - b.position);
      for (const row of rows) renderTurnItem(row.item, false, true);
      // Provider-native subagents often record no usage of their own; then none shows.
      emitContextWindow(latestUsageTurn(viewProjection), true);
      return;
    }
    if (viewSequence !== undefined && item.sequence <= viewSequence) return;
    viewSequence = item.sequence;
    const event = item.event;
    const next = applyOrchestrationV2ProjectionEvent(viewProjection ?? null, event);
    if (!next) return;
    viewProjection = next;
    if (event.type === "turn-item.updated") {
      const visible = next.visibleTurnItems.some((row) => row.sourceItemId === event.payload.id);
      if (visible) renderTurnItem(event.payload, true, true);
    } else if (event.type === "provider-turn.updated") {
      emitContextWindow(next.providerTurns.find((turn) => turn.id === event.payload.id), true);
    }
  };

  /** One side chat row for the side window; like `renderTurnItem`, without grouping or usage. */
  const renderSideItem = (item: OrchestrationV2TurnItem, live: boolean) => {
    if (item.parentItemId !== null) return;
    switch (item.type) {
      case "user_message":
        if (sideRenderedUsers.has(item.messageId)) return;
        sideRenderedUsers.add(item.messageId);
        if (!sideOwnMessageIds.delete(item.messageId)) {
          events.onSideChat({ type: "user", messageId: item.messageId, text: item.text });
        }
        return;
      case "assistant_message":
        if (item.text.length > 0) {
          events.onSideChat({ type: "assistant", messageId: item.messageId, text: item.text });
        }
        return;
      case "reasoning":
        if (live) events.onSideChat({ type: "reasoning", key: item.id, text: item.text });
        return;
      default: {
        const sent = sentMessageFromTurnItem(item);
        if (sent === "pending") return;
        if (sent) {
          events.onSideChat({ type: "assistant", messageId: item.id, text: sent });
          return;
        }
        const row = turnItemToWorkLogLine(item);
        if (row) {
          events.onSideChat({
            type: "activity",
            key: row.key,
            line: row.line,
            tone: row.tone,
            ...(row.body ? { body: row.body } : {}),
          });
        }
      }
    }
  };

  /** The side chat's running turn and pending request, reported on change. */
  const emitSideState = () => {
    if (!sideProjection) return;
    const run = sideProjection.runs.findLast((candidate) => ACTIVE_RUN_STATUSES.has(candidate.status));
    const since = run ? (run.workStartedAt ?? run.startedAt ?? run.requestedAt) : undefined;
    const runningSince = run ? (since ? DateTime.formatIso(since) : "") : undefined;
    if (runningSince !== lastSideRunKey) {
      lastSideRunKey = runningSince;
      events.onSideChat({ type: "state", runningSince });
    }
    const request = pendingRequest(sideProjection);
    const key = request ? `${request.kind}:${request.requestId}` : "";
    if (key !== lastSideRequestKey) {
      lastSideRequestKey = key;
      events.onSideChat({ type: "request", request });
    }
  };

  const handleSideItem = (item: OrchestrationV2ThreadStreamItem) => {
    if (item.kind === "synchronized") return;
    if (item.kind === "unknown-event") {
      sideSequence = Math.max(sideSequence ?? 0, item.sequence);
      return;
    }
    if (item.kind === "snapshot") {
      sideProjection = item.projection;
      sideSequence = item.snapshotSequence;
      const rows = [...sideProjection.visibleTurnItems].sort((a, b) => a.position - b.position);
      for (const row of rows) renderSideItem(row.item, false);
      emitSideState();
      return;
    }
    if (sideSequence !== undefined && item.sequence <= sideSequence) return;
    sideSequence = item.sequence;
    const event = item.event;
    const next = applyOrchestrationV2ProjectionEvent(sideProjection ?? null, event);
    if (!next) return;
    sideProjection = next;
    if (event.type === "turn-item.updated") {
      const visible = next.visibleTurnItems.some((row) => row.sourceItemId === event.payload.id);
      if (visible) renderSideItem(event.payload, true);
    }
    emitSideState();
  };

  /** Starting a thread in an archived project brings the project back, like re-adding its folder. */
  async function unarchiveProject(commands: Commands, projectId: ProjectId): Promise<void> {
    const current = shellSnapshot?.projects.find((item) => item.id === projectId);
    if (current?.archivedAt == null) return;
    try {
      await commands.createProject({
        type: "project.update",
        commandId: CommandId.make(randomUUID()),
        projectId,
        archived: false,
      });
    } catch (error) {
      events.onNote(`could not unarchive project: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function ensureProject(commands: Commands): Promise<OrchestrationProjectShell> {
    const existing = shellSnapshot
      ? findProjectForWorkspace(shellSnapshot.projects, cwdCandidates)
      : undefined;
    if (existing) return existing;

    try {
      await commands.createProject({
        type: "project.create",
        commandId: CommandId.make(randomUUID()),
        projectId: ProjectId.make(randomUUID()),
        title: path.basename(normalizeWorkspacePath(opts.cwd)) || "Project",
        workspaceRoot: normalizeWorkspacePath(opts.cwd),
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      });
    } catch (error) {
      const winner = await waitForProject(1_500);
      if (winner) return winner;
      throw error;
    }
    const created = await waitForProject(5_000);
    if (!created) throw new Error("project was created but did not appear in the shell stream");
    return created;
  }

  const runConnection = async (
    attemptGeneration: number,
    controller: AbortController,
  ): Promise<void> => {
    const url = await socketUrl(opts.serverUrl, opts.token);
    let shellReadyResolve!: () => void;
    const shellReady = new Promise<void>((resolve) => (shellReadyResolve = resolve));
    let sawShell = false;

    const program = Effect.gen(function* () {
      const client = yield* RpcClient.make(TuiRpcGroup);
      config = yield* client["server.getConfig"]({});
      const commands: Commands = {
        getUsage: async (days) => {
          const [config, summary] = await Promise.allSettled([
            Effect.runPromise(client["server.getConfig"]({})),
            Effect.runPromise(client["server.getUsageSummary"](usageWindow(days))),
          ]);
          if (config.status === "rejected" && summary.status === "rejected") throw summary.reason;
          return {
            providers: config.status === "fulfilled" ? config.value.providers : undefined,
            summary: summary.status === "fulfilled" ? summary.value : undefined,
          };
        },
        dispatch: (command) => Effect.runPromise(client["orchestration.dispatchCommand"](command)),
        launchThread: (input) => Effect.runPromise(client["orchestration.launchThread"](input)),
        createProject: (input) => Effect.runPromise(client["projects.mutate"](input)),
        persistAttachments: (input) =>
          Effect.runPromise(client["assets.persistChatAttachments"](input)),
        attachmentUrl: async (attachmentId) => {
          const { relativeUrl } = await Effect.runPromise(
            client["assets.createUrl"]({ resource: { _tag: "attachment", attachmentId } }),
          );
          return new URL(relativeUrl, opts.serverUrl).toString();
        },
        answerSecret: (input) => Effect.runPromise(client["secrets.answerRequest"](input)),
        refreshProviders: (input) => Effect.runPromise(client["server.refreshProviders"](input)),
      };
      activeCommands = commands;
      if (events.onBrowserTabs) {
        const publish = events.onBrowserTabs;
        let tracker: ReturnType<typeof trackBrowserTabs> | undefined;
        let listing: Fiber.Fiber<void, unknown> | undefined;
        yield* client.subscribePreviewEvents({}).pipe(
          Stream.runForEach((event) => Effect.sync(() => tracker?.receive(event))),
          Effect.forkScoped,
        );
        watchTabs = (id) => {
          listing?.interruptUnsafe();
          tracker = undefined;
          publish([]);
          if (!id) return;
          const current = trackBrowserTabs(id, publish);
          tracker = current;
          listing = Effect.runFork(client["preview.list"]({ threadId: id }).pipe(
            Effect.map((snapshot) => {
              if (tracker === current) current.initialize(snapshot);
            }),
            Effect.onError(() => Effect.sync(() => {
              if (tracker === current) tracker = undefined;
            })),
          ));
        };
        yield* Effect.addFinalizer(() => Effect.sync(() => listing?.interruptUnsafe()));
      }
      activeSubscribeThread = (id) => {
        watchTabs?.(viewId ?? id);
        activeThreadFiber?.interruptUnsafe();
        const input =
          threadSequence === undefined ? { threadId: id } : { threadId: id, afterSequence: threadSequence };
        activeThreadFiber = Effect.runFork(
          client["orchestration.subscribeThread"](input).pipe(
            // A switched-away stream may still deliver a few items before it stops.
            Stream.runForEach((item) =>
              Effect.sync(() => {
                if (threadId === id) handleThreadItem(item);
              }),
            ),
            // Interrupts are ours (thread switch, /new, close), not a dead socket.
            Effect.onError((cause) =>
              Effect.sync(() => {
                if (generation === attemptGeneration && !Cause.hasInterruptsOnly(cause)) {
                  controller.abort();
                }
              }),
            ),
          ),
        );
        suggestionFiber?.interruptUnsafe();
        suggestionFiber = undefined;
        // Off in the server's settings, or a server older than the method: no suggestions.
        if (config?.settings?.promptSuggestionsEnabled !== true) return;
        suggestionFiber = Effect.runFork(
          client["orchestration.subscribePromptSuggestion"]({ threadId: id }).pipe(
            Stream.runForEach((next) =>
              Effect.sync(() => {
                if (threadId !== id) return;
                suggestion = next;
                emitSuggestion();
              }),
            ),
            // A failed prediction stream only loses suggestions; the thread's own stream reconnects.
            Effect.ignoreCause,
          ),
        );
      };
      activeSubscribeView = (id) => {
        viewFiber?.interruptUnsafe();
        const input =
          viewSequence === undefined ? { threadId: id } : { threadId: id, afterSequence: viewSequence };
        viewFiber = Effect.runFork(
          client["orchestration.subscribeThread"](input).pipe(
            Stream.runForEach((item) =>
              Effect.sync(() => {
                if (viewId === id) handleViewItem(item);
              }),
            ),
            // A dead socket also ends the thread's own stream, which reconnects both.
            // Anything else (e.g. the child thread is gone) only ends the view.
            Effect.onError((cause) =>
              Effect.sync(() => {
                if (viewId === id && !Cause.hasInterruptsOnly(cause)) {
                  events.onNote(`subagent transcript unavailable: ${errorMessage(Cause.squash(cause))}`);
                }
              }),
            ),
          ),
        );
      };

      activeSubscribeSide = (id) => {
        sideFiber?.interruptUnsafe();
        const input =
          sideSequence === undefined ? { threadId: id } : { threadId: id, afterSequence: sideSequence };
        sideFiber = Effect.runFork(
          client["orchestration.subscribeThread"](input).pipe(
            Stream.runForEach((item) =>
              Effect.sync(() => {
                if (sideId === id) handleSideItem(item);
              }),
            ),
            // A dead socket also ends the thread's own stream, which reconnects both.
            Effect.onError((cause) =>
              Effect.sync(() => {
                if (sideId === id && !Cause.hasInterruptsOnly(cause)) {
                  events.onSideChat({
                    type: "error",
                    text: `side chat unavailable: ${errorMessage(Cause.squash(cause))}`,
                  });
                }
              }),
            ),
          ),
        );
      };

      const shellInput = shellSequence === undefined ? {} : { afterSequence: shellSequence };
      const shellFiber = yield* client["orchestration.subscribeShell"](shellInput).pipe(
        Stream.runForEach((item) =>
          Effect.sync(() => {
            handleShellItem(item);
            if (!sawShell && (item.kind === "snapshot" || shellSnapshot !== undefined)) {
              sawShell = true;
              shellReadyResolve();
            }
          }),
        ),
        Effect.forkScoped,
      );
      if (shellSnapshot !== undefined) shellReadyResolve();
      yield* Effect.promise(() => shellReady);

      if (opts.readOnly) {
        const automatic = resolveModel(opts.modelChoice, undefined, config);
        events.onNote(
          `read-only snapshot: ${shellSnapshot?.projects.length ?? 0} projects, ${shellSnapshot?.threads.length ?? 0} threads`,
        );
        events.onNote(
          automatic
            ? `resolved default model: ${automatic.label} (${automatic.instanceId}/${automatic.model})`
            : "resolved default model: none",
        );
      } else if (!project) {
        const threads = shellSnapshot?.threads ?? [];
        const projects = shellSnapshot?.projects ?? [];
        if (opts.resumeThreadId !== undefined) {
          const thread = findThreadById(threads, opts.resumeThreadId);
          project = projects.find((item) => item.id === thread.projectId);
          if (!project) throw new Error(`project of thread ${thread.id} not found`);
          threadId = thread.id;
        } else if (opts.pickThread) {
          // Picking never creates a project for the directory.
          project = findProjectForWorkspace(projects, cwdCandidates);
          const candidates = project ? threadsForProject(threads, project.id) : [];
          if (candidates.length === 0) {
            throw new Error("no threads for this directory — start one with plain t3t");
          }
          const pick = opts.pickThread;
          const serverConfig = config;
          const rows = candidates.map((thread) => toCandidate(thread, serverConfig));
          const chosen = yield* Effect.promise(() => pick(rows));
          threadId = findThreadById(candidates, chosen).id;
        } else {
          const existing = opts.continueThread
            ? findProjectForWorkspace(projects, cwdCandidates)
            : undefined;
          const latest = existing ? threadsForProject(threads, existing.id)[0] : undefined;
          if (latest) {
            project = existing;
            threadId = latest.id;
          } else {
            if (opts.continueThread) {
              events.onNote("no previous thread in this directory — starting a new one");
            }
            project = yield* Effect.tryPromise({
              try: () => ensureProject(commands),
              catch: (error) => error,
            });
          }
        }
      }

      if (threadId) activeSubscribeThread(threadId);
      if (viewId) activeSubscribeView(viewId);
      if (sideId) activeSubscribeSide(sideId);
      everConnected = true;
      readyResolve();
      // Config may have changed across a reconnect (models, effort choices).
      lastModelKey = undefined;
      emitShellState();
      yield* Fiber.join(shellFiber);
    }).pipe(Effect.scoped, Effect.provide(protocolLayer(url)));

    try {
      await Effect.runPromise(program, { signal: controller.signal });
    } finally {
      if (generation === attemptGeneration) {
        watchTabs = undefined;
        events.onBrowserTabs?.([]);
        activeCommands = undefined;
        activeSubscribeThread = undefined;
        activeSubscribeView = undefined;
        activeSubscribeSide = undefined;
      }
    }
  };

  const supervisor = (async () => {
    let delay = 1_000;
    while (!closed) {
      generation += 1;
      const attemptGeneration = generation;
      currentAbort = new AbortController();
      try {
        await runConnection(attemptGeneration, currentAbort);
      } catch (error) {
        if (closed) break;
        const message = errorMessage(error);
        // Restored panes start at boot, often before `t3 serve` listens:
        // wait for it instead of exiting.
        if (!everConnected && !message.includes(CREDENTIAL_ERROR) && isUnreachable(error)) {
          events.onWaitingForServer?.(Date.now() + STARTUP_RETRY_MS);
          currentAbort = new AbortController();
          await abortableDelay(STARTUP_RETRY_MS, currentAbort.signal);
          continue;
        }
        if (!everConnected) {
          const actionable = message.includes(CREDENTIAL_ERROR)
            ? CREDENTIAL_ERROR
            : isUnreachable(error)
              ? `server unreachable — is \`t3 serve\` running at ${opts.serverUrl}?`
              : message;
          events.onError(actionable);
          readyReject(new Error(actionable));
          return;
        }
        lastStateKey = undefined;
        events.onState("disconnected");
        currentAbort = new AbortController();
        await abortableDelay(delay, currentAbort.signal);
        delay = Math.min(delay * 2, 10_000);
        continue;
      }
    }
  })();

  await ready;

  const reportDispatchError = (error: unknown) => events.onError(errorMessage(error));
  /** Resolves to whether `work` succeeded; a failure is reported here. */
  const enqueue = (work: () => Promise<void>): Promise<boolean> => {
    const done = commandTail.then(work, work).then(
      () => true,
      (error: unknown) => {
        reportDispatchError(error);
        return false;
      },
    );
    commandTail = done.then(() => undefined);
    return done;
  };

  /** Side chat failures belong in its window, not the main thread's state. */
  const enqueueSide = (work: () => Promise<void>) => {
    const target = sideId;
    commandTail = commandTail
      .then(work, work)
      .catch((error: unknown) => {
        const text = errorMessage(error);
        if (target && target === sideId) events.onSideChat({ type: "error", text });
        else events.onNote(`side chat: ${text}`);
      });
  };

  /** Send a prompt to side chat `target`; it starts right away, or queues behind a running turn. */
  const dispatchSideMessage = async (
    commands: Commands,
    target: ThreadId,
    messageId: MessageId,
    text: string,
    images: readonly PromptImage[],
  ) => {
    const attachments =
      images.length === 0
        ? []
        : (
            await commands.persistAttachments({
              threadId: target,
              messageId,
              attachments: images.map((image) => ({ type: "image" as const, ...image })),
            })
          ).attachments;
    const serverResolves = config?.environment?.capabilities?.serverResolvedCommandContext === true;
    const active =
      sideId === target && sideProjection?.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status)) === true;
    await commands.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(randomUUID()),
      createdBy: "user",
      creationSource: CREATION_SOURCE,
      threadId: target,
      messageId,
      text,
      attachments,
      ...(serverResolves ? { deliveryIntent: "auto" as const } : {}),
      dispatchMode:
        serverResolves || !active ? { type: "start_immediately" } : { type: "queue_after_active" },
    });
  };

  /** The run Esc should stop: the shell's active run, else the newest unfinished one. */
  const activeRunId = (): RunId | undefined =>
    shellThread()?.activeRunId ??
    projection?.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status))?.id;

  return {
    hasThread: () => threadId !== undefined,
    currentThread: () =>
      threadId === undefined ? undefined : { id: threadId, title: shellThread()?.title ?? "" },
    sendPrompt: (text, images = []) => {
      // Decide now: the user may leave the subagent view before the queue gets here.
      const viewTarget = viewId;
      const viewThread = viewProjection?.thread;
      const viewRuns = viewProjection?.runs;
      return enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot send prompts");
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — prompt was not sent");
        if (!project || !config) throw new Error("session is not ready to send prompts");
        const messageId = MessageId.make(randomUUID());
        // Images are stored server-side first; the message then references them.
        const persistImages = async (target: ThreadId) =>
          images.length === 0
            ? []
            : (
                await commands.persistAttachments({
                  threadId: target,
                  messageId,
                  attachments: images.map((image) => ({ type: "image" as const, ...image })),
                })
              ).attachments;
        if (viewTarget !== undefined) {
          // Upstream's rule: provider-native children can't take messages; T3-owned ones can.
          if (viewThread && isProviderNativeSubagentThread(viewThread)) {
            throw new Error("this subagent belongs to the provider and can't take messages");
          }
          const childActive = viewRuns?.some((run) => ACTIVE_RUN_STATUSES.has(run.status)) === true;
          const serverResolves = config.environment?.capabilities?.serverResolvedCommandContext === true;
          ownMessageIds.add(messageId);
          try {
            // The child keeps its own model; only the text goes there.
            await commands.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(randomUUID()),
              createdBy: "user",
              creationSource: CREATION_SOURCE,
              threadId: viewTarget,
              messageId,
              text,
              attachments: await persistImages(viewTarget),
              ...(serverResolves ? { deliveryIntent: "auto" as const } : {}),
              dispatchMode:
                serverResolves || !childActive ? { type: "start_immediately" } : { type: "queue_after_active" },
            });
          } catch (error) {
            ownMessageIds.delete(messageId);
            throw error;
          }
          return;
        }
        ownMessageIds.add(messageId);
        try {
          if (threadId === undefined) {
            const selected = resolveModel(draftChoice, project.defaultModelSelection, config);
            if (!selected) {
              throw new Error("no model available — pass --instance <id> --model <model>");
            }
            if (selected.automatic) events.onNote(`using model ${selected.label}`);
            const draft = currentSelection();
            const effort = currentEffort(draft);
            const options =
              effortOverride !== undefined && effort
                ? withOption(draft?.options, effort.optionId, effort.value)
                : draft?.options;
            await unarchiveProject(commands, project.id);
            const id = ThreadId.make(randomUUID());
            await commands.launchThread({
              commandId: CommandId.make(randomUUID()),
              creationSource: CREATION_SOURCE,
              threadId: id,
              projectId: project.id,
              title: truncateThreadTitle(text) || "New thread",
              generateTitle: true,
              modelSelection: {
                instanceId: ProviderInstanceId.make(selected.instanceId),
                model: selected.model,
                ...(options ? { options } : {}),
              },
              runtimeMode: draftPermissionMode ?? runtimeModeFor(config, selected.instanceId),
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              initialMessage: { messageId, text, attachments: await persistImages(id) },
            });
            threadId = id;
            activeSubscribeThread?.(id);
            emitShellState();
            return;
          }
          // Model and effort travel per message; the server stores them on the
          // thread and hands the context over when the provider changes.
          const stored = shellThread()?.modelSelection;
          const selection = currentSelection();
          const effort = currentEffort(selection);
          const effortChanged =
            effort !== undefined && effortOverride !== undefined && effort.value !== effort.stated;
          let modelSelection: OrchestrationV2ThreadShell["modelSelection"] | undefined;
          if (stored && (modelOverride || effortChanged)) {
            const options = effortChanged
              ? withOption(selection?.options, effort.optionId, effort.value)
              : selection?.options;
            modelSelection = modelOverride
              ? {
                  instanceId: ProviderInstanceId.make(modelOverride.instanceId),
                  model: modelOverride.model,
                  ...(options ? { options } : {}),
                }
              : { ...stored, ...(options ? { options } : {}) };
          }
          // Steering keeps the running turn's model, so a switch waits its turn.
          const serverResolves =
            config.environment?.capabilities?.serverResolvedCommandContext === true &&
            !(modelOverride && activeRunId() !== undefined);
          await commands.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(randomUUID()),
            createdBy: "user",
            creationSource: CREATION_SOURCE,
            threadId,
            messageId,
            text,
            attachments: await persistImages(threadId),
            ...(modelSelection ? { modelSelection } : {}),
            // Mid-run prompts: the server steers or queues per provider capability;
            // older servers get an explicit queue so nothing is interrupted.
            ...(serverResolves ? { deliveryIntent: "auto" as const } : {}),
            dispatchMode:
              serverResolves || activeRunId() === undefined
                ? { type: "start_immediately" }
                : { type: "queue_after_active" },
          });
        } catch (error) {
          ownMessageIds.delete(messageId);
          throw error;
        }
      });
    },
    getUsage: async (days) => {
      if (!activeCommands) throw new Error("not connected");
      return activeCommands.getUsage(days);
    },
    listThreads: () => {
      if (!project || !config) return [];
      const serverConfig = config;
      return threadsForProject(shellSnapshot?.threads ?? [], project.id)
        .filter((thread) => thread.id !== threadId)
        .map((thread) => toCandidate(thread, serverConfig));
    },
    switchThread: (id) => {
      const thread = findThreadById(shellSnapshot?.threads ?? [], id);
      resetThreadState();
      threadId = thread.id;
      activeSubscribeThread?.(thread.id);
      emitShellState();
    },
    newThread: (favorite) => {
      // A fresh draft keeps the model and effort last used here (like the permission
      // mode), unless a favorite or a new default is picked, or that model is gone.
      // Already a draft: its choice and effort simply stay.
      let choice = draftChoice;
      let effort = effortOverride;
      if (favorite && config) {
        choice = { instanceId: favorite.instanceId, model: favorite.model, label: favoriteLabel(favorite, config) };
        effort = effortFor(favorite, favorite);
      } else if (defaultPicked) {
        choice = defaultChoice;
        effort = defaultEffort;
      } else if (threadId !== undefined) {
        const previous = currentSelection();
        if (config && previous && !favoriteUnavailableReason(config, previous)) {
          const label = modelLabel(config, previous.instanceId, previous.model);
          choice = { instanceId: previous.instanceId, model: previous.model, label };
          effort = currentEffort(previous)?.value;
        } else {
          if (config && previous) {
            const label = modelLabel(config, previous.instanceId, previous.model);
            events.onNote(`${label} unavailable — using the default model`);
          }
          choice = defaultChoice;
          effort = defaultEffort;
        }
      }
      defaultPicked = false;
      resetThreadState();
      threadId = undefined;
      draftChoice = choice;
      effortOverride = effort;
      events.onState("ready");
      emitModel();
    },
    modelCandidates,
    setDefaultModel: (favorite) => {
      if (!config) return undefined;
      const choice = {
        instanceId: favorite.instanceId,
        model: favorite.model,
        label: favoriteLabel(favorite, config),
      };
      defaultChoice = choice;
      defaultEffort = favorite.effort;
      defaultPicked = true;
      return choice;
    },
    setModel: (favorite) => {
      const candidate = modelCandidates([favorite])[0];
      if (!config || !candidate) {
        events.onNote("models are not loaded yet");
        return;
      }
      const refused = candidate.unavailable ?? candidate.needsNewThread;
      if (refused) {
        events.onNote(`can't switch to ${candidate.label}: ${refused}`);
        return;
      }
      const next = { instanceId: favorite.instanceId, model: favorite.model };
      effortOverride = effortFor(favorite, next);
      if (threadId === undefined) {
        draftChoice = { ...next, label: candidate.label };
      } else {
        const stored = shellThread()?.modelSelection;
        modelOverride = stored && sameModel(stored, next) ? undefined : next;
        if (modelOverride) events.onNote(`${candidate.label} from your next prompt on`);
      }
      emitModel();
    },
    effort: () => currentEffort(currentSelection()),
    setEffort: (value) => {
      effortOverride = value;
      emitModel();
    },
    permissionMode: () => {
      if (threadId !== undefined) return shellThread()?.runtimeMode;
      if (draftPermissionMode) return draftPermissionMode;
      const selection = currentSelection();
      return config && selection ? runtimeModeFor(config, selection.instanceId) : undefined;
    },
    setPermissionMode: (mode) => {
      if (threadId === undefined) {
        draftPermissionMode = mode;
        return;
      }
      const target = threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot change permissions");
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — permission mode was not changed");
        await commands.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          runtimeMode: mode,
        });
      });
    },
    respondToApproval: (requestId, decision, side = false) => {
      const target = side ? sideId : threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot answer approvals");
        if (!target) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — approval answer was not sent");
        await commands.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          requestId: RuntimeRequestId.make(requestId),
          decision,
        });
      });
    },
    answerSecret: async (requestId, answer) => {
      if (opts.readOnly) throw new Error("read-only session cannot answer secret requests");
      const target = threadId;
      const commands = activeCommands;
      if (!target) return;
      if (!commands) throw new Error("not connected — the secret was not sent");
      const values = answer.type === "save" ? Object.entries(answer.values) : [];
      const single = values.length === 1 && values[0]![0] === "" ? values[0]![1] : undefined;
      try {
        await commands.answerSecret({
          threadId: target,
          turnItemId: TurnItemId.make(requestId),
          answer:
            answer.type === "decline"
              ? { type: "decline" }
              : single !== undefined
                ? { type: "save", secret: single }
                : { type: "save", values: Object.fromEntries(values) },
        });
      } catch (error) {
        throw new Error(secretFailureMessage(error));
      }
    },
    answerQuestion: (requestId, answers, side = false) => {
      const target = side ? sideId : threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot answer questions");
        if (!target) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — the answer was not sent");
        await commands.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          requestId: RuntimeRequestId.make(requestId),
          answers,
        });
      });
    },
    dismissQuestion: (requestId, side = false) => {
      const target = side ? sideId : threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot dismiss questions");
        if (!target) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — the question was not dismissed");
        await commands.dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          requestId: RuntimeRequestId.make(requestId),
        });
      });
    },
    settle: () => {
      // Capture the thread now: a following newThread() clears it before this runs.
      const target = threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot settle threads");
        if (!target) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — settle was not sent");
        await commands.dispatch({
          type: "thread.settle",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
        });
      });
    },
    snooze: (until) => {
      // Capture the thread now: a following newThread() clears it before this runs.
      const target = threadId;
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot snooze threads");
        if (!target) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — snooze was not sent");
        await commands.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          snoozedUntil: until.toISOString(),
        });
      });
    },
    interrupt: () => {
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot interrupt turns");
        if (!threadId) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — interrupt was not sent");
        const runId = activeRunId();
        if (!runId) return;
        await commands.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(randomUUID()),
          threadId,
          runId,
          holdQueue: true,
        });
      });
    },
    viewSubagent: (id) => {
      if (id === undefined) {
        if (viewId === undefined) return;
        stopView();
        watchTabs?.(threadId);
        // The transcript was reset: show every row again, own unechoed prompts included.
        renderedUserMessages.clear();
        ownMessageIds.clear();
        replayThread();
        if (projection) emitContextWindow(latestUsageTurn(projection));
        emitSubagents();
        return;
      }
      stopView();
      viewId = ThreadId.make(id);
      watchTabs?.(viewId);
      activeSubscribeView?.(viewId);
      emitSubagents();
    },
    allSubagents: () => listSubagents(projection),
    sideChatUnavailable: () => {
      if (opts.readOnly) return "read-only session";
      if (threadId === undefined) return "side chats start after the first message";
      if (config?.environment?.capabilities?.sideChats !== true) {
        return "this server has no side chats — update t3code";
      }
      if (shellThread()?.lineage.sideChat === true) return "this thread is a side chat already";
      return undefined;
    },
    startSideChat: (text, images = []) => {
      const source = threadId;
      const target = ThreadId.make(randomUUID());
      const messageId = MessageId.make(randomUUID());
      stopSide();
      sideId = target;
      lastSideId = target;
      // The window shows the question right away; its echo is skipped.
      sideOwnMessageIds.add(messageId);
      enqueueSide(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot start side chats");
        if (!source) throw new Error("side chats start after the first message");
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — the side chat was not started");
        // The server hands the thread's context to the fork; no messages are copied.
        await commands.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(randomUUID()),
          createdBy: "user",
          creationSource: CREATION_SOURCE,
          sourceThreadId: source,
          targetThreadId: target,
          sourcePoint: { type: "latest_stable" },
          title: sideChatTitle(text),
          sideChat: true,
        });
        if (sideId === target) activeSubscribeSide?.(target);
        try {
          // Sent even if the window was closed meanwhile: the question was asked.
          await dispatchSideMessage(commands, target, messageId, text, images);
        } catch (error) {
          sideOwnMessageIds.delete(messageId);
          // Drop the empty side chat; one that got its message stays (upstream useSideChat).
          void commands
            .dispatch({
              type: "thread.delete",
              commandId: CommandId.make(randomUUID()),
              threadId: target,
              onlyIfUnused: true,
            })
            .catch(() => undefined);
          if (lastSideId === target) lastSideId = undefined;
          throw error;
        }
      });
    },
    forkThread: async () => {
      if (opts.readOnly) throw new Error("read-only session cannot fork");
      const source = threadId;
      if (!source) throw new Error("nothing to fork yet — send a prompt first");
      const commands = activeCommands;
      if (!commands) throw new Error("not connected — the thread was not forked");
      const target = ThreadId.make(randomUUID());
      // The server names it "<title> fork" and hands the context over.
      await commands.dispatch({
        type: "thread.fork",
        commandId: CommandId.make(randomUUID()),
        createdBy: "user",
        creationSource: CREATION_SOURCE,
        sourceThreadId: source,
        targetThreadId: target,
        sourcePoint: { type: "latest_stable" },
      });
      return target;
    },
    listSideChats: () => {
      if (threadId === undefined || !config) return [];
      const serverConfig = config;
      return sideChatsOf(shellSnapshot?.threads ?? [], threadId).map((thread) => toCandidate(thread, serverConfig));
    },
    reopenSideChat: (id) => {
      const target = id === undefined ? lastSideId : ThreadId.make(id);
      if (target === undefined) return false;
      lastSideId = target;
      stopSide();
      sideId = target;
      activeSubscribeSide?.(target);
      return true;
    },
    sendSidePrompt: (text, images = []) => {
      const target = sideId;
      const messageId = MessageId.make(randomUUID());
      sideOwnMessageIds.add(messageId);
      enqueueSide(async () => {
        if (!target) throw new Error("no side chat open");
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — the prompt was not sent");
        try {
          await dispatchSideMessage(commands, target, messageId, text, images);
        } catch (error) {
          sideOwnMessageIds.delete(messageId);
          throw error;
        }
      });
    },
    interruptSideChat: () => {
      const target = sideId;
      const runId = sideProjection?.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status))?.id;
      enqueueSide(async () => {
        if (!target || !runId) return;
        const commands = activeCommands;
        if (!commands) throw new Error("not connected — interrupt was not sent");
        await commands.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(randomUUID()),
          threadId: target,
          runId,
          holdQueue: true,
        });
      });
    },
    closeSideChat: () => {
      stopSide();
      emitSideStatus();
    },
    viewingChanged: () => trackVisit(),
    close: async () => {
      closed = true;
      if (visitTimer !== undefined) clearTimeout(visitTimer);
      if (skillsTimer !== undefined) clearTimeout(skillsTimer);
      activeCommands = undefined;
      activeSubscribeThread = undefined;
      activeSubscribeView = undefined;
      activeThreadFiber?.interruptUnsafe();
      suggestionFiber?.interruptUnsafe();
      viewFiber?.interruptUnsafe();
      sideFiber?.interruptUnsafe();
      activeSubscribeSide = undefined;
      currentAbort?.abort();
      await supervisor;
    },
  };
}
