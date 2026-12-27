import path from "node:path";
import * as DateTime from "effect/DateTime";
import type {
  OrchestrationProjectShell,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderGoal,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  RuntimeMode,
} from "../../vendor/t3code/contracts/index.js";
import { backgroundWorkHoldsCompletion } from "../../vendor/t3code/shared/orchestrationV2PendingBackgroundWork.js";
import { secretRequestPageUrl } from "../../vendor/t3code/contracts/secretRequest.js";
import type { TuiOptionDescriptor, TuiProviderSkills, TuiServerConfig } from "./rpc.js";
import type {
  ApprovalRequest,
  EffortState,
  ModelChoice,
  PendingRequest,
  PromptCacheTtlLookup,
  QuestionRequest,
  SecretInput,
  SecretRequest,
  SkillInfo,
  SubagentInfo,
  SubagentStatus,
  ThreadState,
} from "./types.js";

/** Run statuses that hold the thread busy (upstream client-runtime ACTIVE_RUN_STATUSES). */
export const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export interface ResolvedModel {
  readonly instanceId: string;
  readonly model: string;
  readonly label: string;
  readonly automatic: boolean;
}

export function truncateThreadTitle(prompt: string): string {
  const oneLine = prompt.replace(/\s+/g, " ").trim();
  return oneLine.slice(0, 60);
}

export function normalizeWorkspacePath(value: string): string {
  const normalized = path.normalize(path.resolve(value));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function findProjectForWorkspace(
  projects: readonly OrchestrationProjectShell[],
  cwdCandidates: readonly string[],
): OrchestrationProjectShell | undefined {
  const candidates = new Set(cwdCandidates.map(normalizeWorkspacePath));
  return projects.find((project) => candidates.has(normalizeWorkspacePath(project.workspaceRoot)));
}

export function resolveModel(
  explicit: ModelChoice | undefined,
  projectDefault: { readonly instanceId: string; readonly model: string } | null | undefined,
  config: TuiServerConfig,
): ResolvedModel | undefined {
  if (explicit) return { ...explicit, automatic: false };
  if (projectDefault) {
    return {
      ...projectDefault,
      label: modelLabel(config, projectDefault.instanceId, projectDefault.model),
      automatic: true,
    };
  }
  const provider = config.providers.find(
    (item) => item.enabled && item.installed && item.availability !== "unavailable" && item.models.length > 0,
  );
  if (!provider) return undefined;
  const model = provider.models.find((item) => item.isDefault === true) ?? provider.models[0];
  if (!model) return undefined;
  return {
    instanceId: provider.instanceId,
    model: model.slug,
    label: `${provider.displayName ?? provider.instanceId} / ${model.name || model.slug}`,
    automatic: true,
  };
}

/** Claude gets the SDK's auto mode (classifier-approved actions); other providers keep full access. */
export function runtimeModeFor(config: TuiServerConfig, instanceId: string): RuntimeMode {
  const provider = config.providers.find((item) => item.instanceId === instanceId);
  return provider?.driver === "claudeAgent" ? "auto" : "full-access";
}

export function modelLabel(config: TuiServerConfig, instanceId: string, slug: string): string {
  const provider = config.providers.find((item) => item.instanceId === instanceId);
  const model = provider?.models.find((item) => item.slug === slug);
  return `${provider?.displayName ?? instanceId} / ${model?.name ?? slug}`;
}

/** Why `favorite` can't be used on this server at all; undefined when it can. */
export function favoriteUnavailableReason(
  config: TuiServerConfig,
  favorite: { readonly instanceId: string; readonly model: string },
): string | undefined {
  const provider = config.providers.find((item) => item.instanceId === favorite.instanceId);
  if (!provider) return `no provider instance "${favorite.instanceId}"`;
  const name = provider.displayName ?? provider.instanceId;
  if (!provider.enabled) return `${name} is disabled`;
  if (!provider.installed) return `${name} is not installed`;
  if (provider.availability === "unavailable") return `${name} is unavailable`;
  if (!provider.models.some((item) => item.slug === favorite.model)) {
    return `${name} has no model "${favorite.model}"`;
  }
  return undefined;
}

type ProviderHandoffInput = Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "providerSessions" | "providerThreads"
> & {
  readonly thread: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "id" | "activeProviderThreadId" | "historyOrigin" | "modelSelection"
  >;
};

/**
 * Whether the thread can move to another provider (the server hands the
 * context over). Mirrors upstream client-runtime threadSupportsProviderHandoff.
 */
export function threadSupportsProviderHandoff(projection: ProviderHandoffInput | undefined): boolean {
  if (!projection) return false;
  const activeRun = projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status));
  const providerThreadId = activeRun?.providerThreadId ?? projection.thread.activeProviderThreadId;
  const attached =
    (providerThreadId === null
      ? undefined
      : projection.providerThreads.find((thread) => thread.id === providerThreadId)) ??
    projection.providerThreads.find(
      (thread) => thread.appThreadId === projection.thread.id && thread.providerSessionId !== null,
    );
  const sessionId = attached?.providerSessionId ?? null;
  const session =
    sessionId !== null
      ? projection.providerSessions.find((item) => item.id === sessionId)
      : projection.providerSessions.findLast(
          (item) => item.status !== "stopped" && item.status !== "error",
        );
  if (session) return session.capabilities.sessions.supportsProviderSwitchingViaHandoff;
  if (activeRun) return false;
  if (projection.thread.historyOrigin === "v1_import" || projection.runs.length === 0) return true;
  // A detached session's native provider thread still carries the handoff.
  return projection.providerThreads.some(
    (thread) =>
      thread.id === projection.thread.activeProviderThreadId &&
      thread.appThreadId === projection.thread.id &&
      thread.providerInstanceId === projection.thread.modelSelection.instanceId &&
      thread.nativeThreadRef !== null,
  );
}

/**
 * Why a started thread can't switch from `current` to `next` in place;
 * undefined when it can. Mirrors upstream getStartedThreadModelChangeBlockReason.
 */
export function modelChangeBlockReason(input: {
  readonly config: TuiServerConfig;
  readonly current: { readonly instanceId: string; readonly model: string };
  readonly next: { readonly instanceId: string; readonly model: string };
  readonly supportsProviderHandoff: boolean;
}): string | undefined {
  const { config, current, next } = input;
  if (current.instanceId !== next.instanceId) {
    return input.supportsProviderHandoff ? undefined : "this thread can't switch providers";
  }
  if (current.model === next.model) return undefined;
  const fixed = (instanceId: string) =>
    config.providers.find((item) => item.instanceId === instanceId)?.requiresNewThreadForModelChange ===
    true;
  return fixed(current.instanceId) ? "this provider can't change models mid-thread" : undefined;
}

type ThreadStateInput = Pick<
  OrchestrationV2ThreadShell,
  | "status"
  | "activityRunStatus"
  | "activityRunStartedAt"
  | "latestRunStartedAt"
  | "latestRunRequestedAt"
  | "latestRunCompletedAt"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
  | "lastError"
>;

export interface DerivedThreadState {
  readonly state: ThreadState;
  readonly detail?: string;
  /** ISO start of the running turn; while `waitingOn`, when the turn ended. */
  readonly runningSince?: string;
  /**
   * Set when the turn has ended but awaited background work holds the thread
   * (upstream "Waiting · <label>"); the agent wakes again when it finishes.
   */
  readonly waitingOn?: string;
}

/** Mirrors upstream's agent-awareness phases (shared/agentAwareness.ts). */
export function deriveThreadState(thread: ThreadStateInput): DerivedThreadState {
  if (thread.pendingRuntimeRequest && thread.pendingRuntimeRequest.kind !== "auth_refresh") {
    return { state: "blocked" };
  }
  const running = () => {
    const since =
      thread.activityRunStartedAt ?? thread.latestRunStartedAt ?? thread.latestRunRequestedAt;
    return since
      ? { state: "running" as const, runningSince: DateTime.formatIso(since) }
      : { state: "running" as const };
  };
  switch (thread.activityRunStatus ?? thread.status) {
    case "preparing":
    case "starting":
    case "running":
    case "waiting":
      return running();
    case "completed": {
      // Subagents/awaited work wake the agent again; a dev server left running does not.
      const tasks = thread.pendingBackgroundTasks ?? [];
      if (!backgroundWorkHoldsCompletion(tasks)) return { state: "ready" };
      const waitingOn = describeHoldingWork(tasks);
      const ended = thread.latestRunCompletedAt;
      return ended
        ? { state: "running", waitingOn, runningSince: DateTime.formatIso(ended) }
        : { state: "running", waitingOn };
    }
    case "failed":
      return thread.lastError ? { state: "error", detail: thread.lastError } : { state: "error" };
    default:
      return { state: "ready" };
  }
}

const BACKGROUND_KIND_LABELS: ReadonlyArray<
  readonly [OrchestrationV2PendingBackgroundTask["kind"], string]
> = [
  ["subagent", "subagent"],
  ["background_task", "task"],
  ["monitor", "monitor"],
  ["command", "shell"],
];

const HOLDING_DESCRIPTION_MAX = 60;

/**
 * Upstream presentPendingBackgroundWork title for the work holding a completed
 * run: "Waiting · <description>" for one named task, else "Waiting on …".
 */
export function describeHoldingWork(
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "kind" | "awaited" | "description">>,
): string {
  const holding = tasks.filter((task) => backgroundWorkHoldsCompletion([task]));
  const [only] = holding;
  if (holding.length === 1 && only) {
    const description = only.description?.replace(/\s+/g, " ").trim();
    if (description) {
      const clipped =
        description.length > HOLDING_DESCRIPTION_MAX
          ? description.slice(0, HOLDING_DESCRIPTION_MAX - 1) + "…"
          : description;
      return `Waiting · ${clipped}`;
    }
    const label = BACKGROUND_KIND_LABELS.find(([kind]) => kind === only.kind)?.[1] ?? "task";
    return `Waiting on a ${label}`;
  }
  return `Waiting on ${summarizeBackgroundWork(holding) ?? "background work"}`;
}

/** "1 subagent, 2 shells" for the work a thread left running; undefined when none. */
export function summarizeBackgroundWork(
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "kind">>,
): string | undefined {
  const parts = BACKGROUND_KIND_LABELS.flatMap(([kind, label]) => {
    const count = tasks.filter((task) => task.kind === kind).length;
    return count === 0 ? [] : [`${count} ${label}${count === 1 ? "" : "s"}`];
  });
  return parts.length === 0 ? undefined : parts.join(", ");
}

type LatestThreadInput = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "lineage" | "archivedAt" | "deletedAt" | "latestUserMessageAt" | "updatedAt"
>;

/** Upstream threadSort "updated_at" rule: latest user message, else updatedAt/createdAt. */
export function threadActivityMs(thread: LatestThreadInput): number {
  return DateTime.toEpochMillis(thread.latestUserMessageAt ?? thread.updatedAt);
}

/** Live project threads excluding side chats, most recently active first. */
export function threadsForProject<T extends LatestThreadInput>(
  threads: readonly T[],
  projectId: string,
): T[] {
  return threads
    .filter(
      (thread) =>
        thread.projectId === projectId &&
        thread.lineage.sideChat !== true &&
        thread.archivedAt === null &&
        thread.deletedAt === null,
    )
    .map((thread) => ({ thread, ms: threadActivityMs(thread) }))
    .sort((a, b) => b.ms - a.ms || (a.thread.id < b.thread.id ? 1 : a.thread.id > b.thread.id ? -1 : 0))
    .map(({ thread }) => thread);
}

export function sideChatTitle(question: string): string {
  const words = question.trim().split(/\s+/, 6);
  const title = words.slice(0, 5).join(" ");
  if (!title) return "Side chat";
  const chars = Array.from(title);
  if (chars.length > 48) return chars.slice(0, 47).join("").trimEnd() + "…";
  return words.length > 5 ? title + "…" : title;
}

/** Side chats of `parentId` (not archived/deleted), most recently active first. */
export function sideChatsOf<T extends LatestThreadInput>(
  threads: readonly T[],
  parentId: string,
): T[] {
  return threads
    .filter(
      (thread) =>
        thread.lineage.sideChat === true &&
        thread.lineage.parentThreadId === parentId &&
        thread.archivedAt === null &&
        thread.deletedAt === null,
    )
    .map((thread) => ({ thread, ms: threadActivityMs(thread) }))
    .sort((a, b) => b.ms - a.ms || (a.thread.id < b.thread.id ? 1 : a.thread.id > b.thread.id ? -1 : 0))
    .map(({ thread }) => thread);
}

export function latestThreadForProject<T extends LatestThreadInput>(
  threads: readonly T[],
  projectId: string,
): T | undefined {
  return threadsForProject(threads, projectId)[0];
}

/**
 * Thread by full id or unique id prefix (as copied from the web UI URL).
 * Deleted threads never match; archived ones do, since the id is explicit.
 */
export function findThreadById<T extends { readonly id: string; readonly deletedAt: unknown }>(
  threads: readonly T[],
  idOrPrefix: string,
): T {
  const live = threads.filter((thread) => thread.deletedAt === null);
  const exact = live.find((thread) => thread.id === idOrPrefix);
  if (exact) return exact;
  const matches = live.filter((thread) => thread.id.startsWith(idOrPrefix));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw new Error(`no thread with id ${idOrPrefix}`);
  throw new Error(`thread id prefix ${idOrPrefix} is ambiguous (${matches.length} threads)`);
}

/**
 * Upstream's reasoning select ids (client-runtime modelTraits REASONING_SELECT_DESCRIPTOR_IDS),
 * plus OpenCode's "variant" and Antigravity's ACP "thought_level", which the web UI also
 * presents as reasoning.
 */
const EFFORT_OPTION_IDS = ["reasoningEffort", "effort", "reasoning", "thinking", "variant", "thought_level"];

export interface OptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface SelectionInput {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: ReadonlyArray<OptionSelection> | undefined;
}

/** The model's effort-like select descriptor, if it has one. */
export function effortDescriptor(
  config: TuiServerConfig,
  instanceId: string,
  model: string,
): TuiOptionDescriptor | undefined {
  const descriptors = config.providers
    .find((item) => item.instanceId === instanceId)
    ?.models.find((item) => item.slug === model)?.capabilities?.optionDescriptors;
  if (!descriptors) return undefined;
  for (const id of EFFORT_OPTION_IDS) {
    const descriptor = descriptors.find((item) => item.id === id && item.type === "select");
    if (descriptor && effortChoices(descriptor).length > 0) return descriptor;
  }
  return undefined;
}

function effortChoices(descriptor: TuiOptionDescriptor) {
  const injected = new Set(descriptor.promptInjectedValues ?? []);
  return (descriptor.options ?? []).filter((choice) => !injected.has(choice.id));
}

/**
 * Effective effort for a selection: pending override, else the value stated on
 * the selection, else the model's current/default choice. Undefined when the
 * model has no effort setting.
 */
export function resolveEffort(
  config: TuiServerConfig,
  selection: SelectionInput,
  override: string | undefined,
): EffortState | undefined {
  const descriptor = effortDescriptor(config, selection.instanceId, selection.model);
  if (!descriptor) return undefined;
  const choices = effortChoices(descriptor);
  const known = (value: unknown): string | undefined =>
    typeof value === "string" && choices.some((choice) => choice.id === value) ? value : undefined;
  const stated = known(selection.options?.find((option) => option.id === descriptor.id)?.value);
  const value =
    known(override) ??
    stated ??
    known(descriptor.currentValue) ??
    choices.find((choice) => choice.isDefault === true)?.id ??
    choices[0]!.id;
  const label = choices.find((choice) => choice.id === value)?.label ?? value;
  return {
    optionId: descriptor.id,
    value,
    label,
    choices: choices.map((choice) => choice.id),
    choiceLabels: choices.map((choice) => choice.label ?? choice.id),
    stated,
  };
}

/** The choice `input` names, by id or label, ignoring case; undefined if none. */
export function matchEffort(effort: EffortState, input: string): string | undefined {
  const wanted = input.trim().toLowerCase();
  const index = effort.choices.findIndex(
    (id, i) => id.toLowerCase() === wanted || effort.choiceLabels[i]?.toLowerCase() === wanted,
  );
  return index < 0 ? undefined : effort.choices[index];
}

/** `options` with `id` set to `value`, preserving the other selections and their order. */
export function withOption(
  options: ReadonlyArray<OptionSelection> | undefined,
  id: string,
  value: string,
): OptionSelection[] {
  const rest = options ?? [];
  return rest.some((option) => option.id === id)
    ? rest.map((option) => (option.id === id ? { id, value } : option))
    : [...rest, { id, value }];
}

interface PromptCacheTurn {
  readonly providerThreadId: string;
  readonly tokenUsage?:
    | {
        readonly updatedAt: string;
        readonly promptCacheTtlMs?: number | undefined;
        readonly promptCacheExpiresAt?: string | undefined;
      }
    | undefined;
}

export interface PromptCacheExpiry {
  /** Epoch ms when the provider drops the cached prompt. */
  readonly expiresAt: number;
  /** False only when the server stated the expiry itself. */
  readonly estimated: boolean;
}

/**
 * When `turn`'s prompt cache goes cold. Prefers the server's expiry; otherwise
 * the turn's TTL, the provider thread's last reported TTL (Claude reports none
 * for a request served fully from cache), then the configured fallback —
 * each counted from the turn's last usage update.
 */
export function promptCacheExpiry(input: {
  readonly turn: PromptCacheTurn;
  readonly turns: readonly PromptCacheTurn[];
  readonly providerThreads: readonly {
    readonly id: string;
    readonly driver: string;
    readonly providerInstanceId: string;
  }[];
  readonly runs: readonly {
    readonly providerThreadId: string | null;
    readonly ordinal: number;
    readonly modelSelection: { readonly model: string };
  }[];
  readonly configuredTtl?: PromptCacheTtlLookup | undefined;
}): PromptCacheExpiry | undefined {
  const usage = input.turn.tokenUsage;
  if (!usage) return undefined;
  const stated = Date.parse(usage.promptCacheExpiresAt ?? "");
  if (Number.isFinite(stated)) return { expiresAt: stated, estimated: false };

  const providerThreadId = input.turn.providerThreadId;
  let reported = usage.promptCacheTtlMs === undefined ? undefined : usage;
  if (!reported) {
    for (const turn of input.turns) {
      const candidate = turn.tokenUsage;
      if (turn.providerThreadId !== providerThreadId || candidate?.promptCacheTtlMs === undefined) {
        continue;
      }
      if (!reported || candidate.updatedAt > reported.updatedAt) reported = candidate;
    }
  }
  const ttl = reported?.promptCacheTtlMs ?? configuredTtlFor(input, providerThreadId);
  const updatedAt = Date.parse(usage.updatedAt);
  if (ttl === undefined || !Number.isFinite(updatedAt)) return undefined;
  return { expiresAt: updatedAt + ttl, estimated: true };
}

function configuredTtlFor(
  input: Parameters<typeof promptCacheExpiry>[0],
  providerThreadId: string,
): number | undefined {
  const providerThread = input.providerThreads.find((thread) => thread.id === providerThreadId);
  if (!providerThread || !input.configuredTtl) return undefined;
  const latestRun = input.runs
    .filter((run) => run.providerThreadId === providerThreadId)
    .toSorted((a, b) => b.ordinal - a.ordinal)[0];
  return input.configuredTtl({
    model: latestRun?.modelSelection.model,
    instanceId: providerThread.providerInstanceId,
    driver: providerThread.driver,
  });
}

const APPROVAL_TITLES: Record<string, string> = {
  command: "Run command",
  "file-read": "Read file",
  "file-change": "Edit file",
  "mcp-elicitation": "MCP request",
  permission: "Grant permission",
};

const DEFAULT_APPROVAL_OPTIONS: ApprovalRequest["options"] = [
  { decision: "accept", label: "Yes" },
  { decision: "acceptForSession", label: "Yes, and don't ask again this session" },
  { decision: "decline", label: "No" },
];

type RequestProjection = Pick<OrchestrationV2ThreadProjection, "runtimeRequests" | "turnItems"> & {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "id">;
};
type TurnItem = OrchestrationV2ThreadProjection["turnItems"][number];
type ItemOf<T extends TurnItem["type"]> = Extract<TurnItem, { type: T }>;

/**
 * The oldest request still waiting on the user: an approval or question whose
 * runtime request the provider can still take a reply for, or a secret/link
 * card asked in this thread (a fork's inherited cards are answered where asked).
 */
export function pendingRequest(projection: RequestProjection | undefined): PendingRequest | undefined {
  if (!projection) return undefined;
  const answerable = new Set(
    projection.runtimeRequests
      .filter((request) => request.status === "pending" && request.responseCapability.type !== "not_resumable")
      .map((request) => request.id as string),
  );
  const local = projection.thread.id;
  let oldest: TurnItem | undefined;
  for (const item of projection.turnItems) {
    const waiting =
      item.type === "approval_request" || item.type === "user_input_request"
        ? answerable.has(item.requestId)
        : item.type === "secret_request"
          ? item.secretStatus === "pending" && item.threadId === local
          : item.type === "link_request"
            ? item.linkStatus === "pending" && item.threadId === local
            : false;
    if (waiting && (!oldest || item.ordinal < oldest.ordinal)) oldest = item;
  }
  switch (oldest?.type) {
    case "approval_request":
      return approvalRequest(oldest);
    case "user_input_request":
      return questionRequest(oldest, projection.runtimeRequests);
    case "secret_request":
      return secretRequest(oldest);
    case "link_request":
      return {
        kind: "unsupported",
        requestId: oldest.id,
        title: "Link another machine",
        detail: [oldest.reason.trim(), oldest.url].filter(Boolean).join(" · ") || undefined,
      };
    default:
      return undefined;
  }
}

function approvalRequest(item: ItemOf<"approval_request">): ApprovalRequest {
  const title = APPROVAL_TITLES[item.requestKind] ?? "Approve";
  const override =
    item.fullAccessOverride === "ask_rule"
      ? "asked despite full access: one of your ask rules matched"
      : item.fullAccessOverride === "provider_check"
        ? "asked despite full access: the provider always checks this"
        : undefined;
  const reason = [item.reason?.trim(), override].filter(Boolean).join(" · ") || undefined;
  const detail = item.prompt?.trim() || item.appName || item.title?.trim() || undefined;
  return {
    kind: "approval",
    requestId: item.requestId,
    title: item.requestKind === "mcp-elicitation" && item.appName ? `${item.appName} asks` : title,
    detail,
    reason,
    options:
      item.options && item.options.length > 0
        ? item.options.map((option) => ({
            decision: option.decision,
            label: option.label,
            ...(option.warning ? { warning: option.warning } : {}),
          }))
        : DEFAULT_APPROVAL_OPTIONS,
  };
}

function questionRequest(
  item: ItemOf<"user_input_request">,
  requests: RequestProjection["runtimeRequests"],
): QuestionRequest {
  const capability = requests.find((request) => request.id === item.requestId)?.responseCapability.type;
  return {
    kind: "question",
    requestId: item.requestId,
    questions: item.questions.map((question) => ({
      id: question.id,
      header: question.header,
      question: question.question,
      options: question.options.map((option) => ({
        label: option.label,
        description: option.description,
        ...(option.value !== undefined ? { value: option.value } : {}),
      })),
      multiSelect: question.multiSelect ?? false,
      allowCustomAnswer: question.allowCustomAnswer !== false,
    })),
    // Upstream derivePendingThreadRequests: message-mode questions may be dismissed.
    dismissible: item.responseMode === "message" || capability === "message",
  };
}

function secretRequest(item: ItemOf<"secret_request">): SecretRequest {
  const inputs: SecretInput[] =
    item.fields === undefined
      ? [{ key: "", label: item.label, placeholder: item.placeholder ?? "Paste the secret", secret: true }]
      : item.fields.map((field) => ({
          key: field.name,
          label: field.label,
          placeholder: field.placeholder ?? "",
          secret: field.secret !== false,
        }));
  // Only http(s), so an agent cannot make the link open another scheme (upstream secretRequestLink).
  const url = item.url ? secretRequestPageUrl(item.url)?.href : undefined;
  // Upstream secretRequestPrivacyNote.
  const privacy =
    item.delivery !== "file"
      ? "Stored securely, never shown to the agent"
      : `Kept out of chat, in a private file${item.fields === undefined ? "" : "s"} this agent's commands can read for 24 hours`;
  return { kind: "secret", requestId: item.id, title: item.label, reason: item.reason.trim(), url, privacy, inputs };
}

/** Upstream VISIT_DISPATCH_THROTTLE_MS: visits at most this often while a run streams. */
export const VISIT_THROTTLE_MS = 10_000;

export type VisitPlan =
  | { readonly kind: "none" }
  | { readonly kind: "now"; readonly visitedAt: string }
  | { readonly kind: "later"; readonly delayMs: number };

/**
 * The visit to record for the shown thread, after upstream's
 * createThreadVisitTracker (client-runtime threadVisits.ts) minus opens and
 * search ranking. The read watermark is the thread's updatedAt, or a snooze
 * end that passed after it (the thread woke). A finished run not seen yet,
 * or a wake, goes out at once; other updates at most every VISIT_THROTTLE_MS.
 * `lastDispatched` keeps a mark-unread from elsewhere sticky: a watermark
 * already sent is not sent again.
 */
export function planVisit(
  shell: Pick<
    OrchestrationV2ThreadShell,
    "updatedAt" | "lastVisitedAt" | "latestRunCompletedAt" | "snoozedUntil"
  >,
  state: { readonly lastDispatched: number | undefined; readonly lastDispatchAt: number; readonly now: number },
): VisitPlan {
  // Servers without visit tracking leave lastVisitedAt undefined.
  if (shell.lastVisitedAt === undefined) return { kind: "none" };
  const updated = DateTime.toEpochMillis(shell.updatedAt);
  const snoozeEnd = shell.snoozedUntil ? DateTime.toEpochMillis(shell.snoozedUntil) : undefined;
  const woke = snoozeEnd !== undefined && snoozeEnd <= state.now && snoozeEnd > updated;
  const at = woke ? snoozeEnd : updated;
  const visited = shell.lastVisitedAt ? DateTime.toEpochMillis(shell.lastVisitedAt) : undefined;
  if (visited !== undefined && visited >= at) return { kind: "none" };
  if (state.lastDispatched !== undefined && state.lastDispatched >= at) return { kind: "none" };
  const completed = shell.latestRunCompletedAt
    ? DateTime.toEpochMillis(shell.latestRunCompletedAt)
    : undefined;
  const unseenCompletion = completed !== undefined && (visited === undefined || completed > visited);
  const elapsed = state.now - state.lastDispatchAt;
  if (unseenCompletion || woke || elapsed >= VISIT_THROTTLE_MS) {
    return { kind: "now", visitedAt: new Date(at).toISOString() };
  }
  return { kind: "later", delayMs: VISIT_THROTTLE_MS - elapsed };
}

const SUBAGENT_STATUS: Record<OrchestrationV2Subagent["status"], SubagentStatus> = {
  pending: "running",
  running: "running",
  waiting: "running",
  idle: "done",
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

const SUBAGENT_TITLE_MAX = 60;

function subagentTitle(subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">): string {
  const text = (subagent.title?.trim() || subagent.prompt.split("\n").find((line) => line.trim()) || "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return "subagent";
  return text.length > SUBAGENT_TITLE_MAX ? text.slice(0, SUBAGENT_TITLE_MAX - 1) + "…" : text;
}

type SubagentProjectionInput = {
  readonly subagents: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      | "childThreadId"
      | "runId"
      | "origin"
      | "title"
      | "prompt"
      | "status"
      | "progress"
      | "startedAt"
      | "completedAt"
      | "updatedAt"
      | "providerInstanceId"
      | "model"
      | "modelSelection"
    >
  >;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2ThreadProjection["runs"][number], "id" | "ordinal">>;
};

/**
 * What a subagent runs on, when known: its child thread's model, else the one it
 * was launched with. Provider-native ones often inherit and record none.
 */
function subagentModel(
  subagent: SubagentProjectionInput["subagents"][number],
  options: {
    readonly config?: TuiServerConfig;
    readonly threadSelection?: (threadId: string) => SelectionInput | undefined;
  },
): Pick<SubagentInfo, "model" | "effort"> {
  const { config } = options;
  if (!config) return {};
  const selection: SelectionInput | undefined =
    (subagent.childThreadId ? options.threadSelection?.(subagent.childThreadId) : undefined) ??
    subagent.modelSelection ??
    (subagent.model ? { instanceId: subagent.providerInstanceId, model: subagent.model } : undefined);
  if (!selection) return {};
  // Only an effort the record states: defaults would be a guess about the provider's choice.
  const effort = resolveEffort(config, selection, undefined)?.stated;
  return {
    model: modelLabel(config, selection.instanceId, selection.model),
    ...(effort ? { effort } : {}),
  };
}

/**
 * Viewable subagents (those with a child thread), spawn order. With `recentOnly`,
 * just those worth a row under the status line: still working, spawned by the
 * latest run, or `keep` (the one being viewed).
 */
export function listSubagents(
  projection: SubagentProjectionInput | undefined,
  options: {
    readonly recentOnly?: boolean;
    readonly keep?: string;
    /** Names models; without it rows carry no model. */
    readonly config?: TuiServerConfig;
    /** A child thread's current model (it may have switched since launch). */
    readonly threadSelection?: (threadId: string) => SelectionInput | undefined;
  } = {},
): SubagentInfo[] {
  if (!projection) return [];
  let latestRun: { id: string; ordinal: number } | undefined;
  for (const run of projection.runs) if (!latestRun || run.ordinal > latestRun.ordinal) latestRun = run;
  const millis = (value: DateTime.Utc | null) => (value ? DateTime.toEpochMillis(value) : undefined);
  const seen = new Set<string>();
  const rows: Array<SubagentInfo & { order: number }> = [];
  // Later records win: walk newest first and keep the first per child thread.
  for (const subagent of [...projection.subagents].reverse()) {
    const threadId = subagent.childThreadId;
    if (threadId === null || seen.has(threadId)) continue;
    seen.add(threadId);
    const status = SUBAGENT_STATUS[subagent.status] ?? "done";
    if (
      options.recentOnly &&
      status !== "running" &&
      threadId !== options.keep &&
      (latestRun === undefined || subagent.runId !== latestRun.id)
    ) {
      continue;
    }
    const startedAt = millis(subagent.startedAt);
    rows.push({
      threadId,
      title: subagentTitle(subagent),
      status,
      progress: subagent.progress?.replace(/\s+/g, " ").trim() || undefined,
      startedAt,
      completedAt: status === "running" ? undefined : millis(subagent.completedAt),
      canMessage: subagent.origin === "app_owned",
      ...subagentModel(subagent, options),
      order: startedAt ?? DateTime.toEpochMillis(subagent.updatedAt),
    });
  }
  return rows.sort((a, b) => a.order - b.order).map(({ order: _order, ...row }) => row);
}

/**
 * The skills a user can invoke with `instanceId` in `cwd`, from a
 * `server.refreshProviders` reply: the workspace snapshot's when the server
 * has one, else the machine-wide list. Disabled and agent-only skills are
 * left out, and a name shows once. `pending` while the workspace scan runs.
 */
export function skillsForWorkspace(
  providers: readonly TuiProviderSkills[],
  instanceId: string,
  cwd: string,
): { skills: SkillInfo[]; pending: boolean } {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (!provider) return { skills: [], pending: false };
  const snapshots = provider.workspaceSnapshots ?? [];
  const snapshot =
    snapshots.find((candidate) => normalizeWorkspacePath(candidate.cwd) === cwd) ??
    (snapshots.length === 1 ? snapshots[0] : undefined);
  const source = snapshot?.skills ?? provider.skills ?? [];
  const seen = new Set<string>();
  const skills: SkillInfo[] = [];
  for (const skill of source) {
    const key = skill.name.trim().toLowerCase();
    if (!skill.enabled || skill.userInvocable === false || seen.has(key)) continue;
    seen.add(key);
    const description = (skill.shortDescription ?? skill.description)?.replace(/\s+/g, " ").trim();
    skills.push(description ? { name: skill.name, description } : { name: skill.name });
  }
  return { skills, pending: !snapshot || snapshot.slashCommandsPending === true };
}

/** The goal of the thread's active provider thread, as upstream's web ChatView picks it. */
export function threadGoal(
  projection:
    | (Pick<OrchestrationV2ThreadProjection, "providerThreads"> & {
        readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
      })
    | undefined,
): OrchestrationV2ProviderGoal | undefined {
  if (!projection) return undefined;
  const active = projection.thread.activeProviderThreadId;
  return projection.providerThreads.find((thread) => thread.id === active)?.goal ?? undefined;
}

/**
 * Whether the server runs `/goal` natively for this provider; mirrors upstream
 * Orchestrator.goalDriverFor. OpenCode and Antigravity tell per session, so a
 * draft of theirs doesn't know yet.
 */
export function supportsNativeGoals(
  driver: string | undefined,
  instanceId: string,
  projection: Pick<OrchestrationV2ThreadProjection, "providerSessions"> | undefined,
): boolean {
  if (driver === "codex" || driver === "claudeAgent") return true;
  if (driver !== "opencode" && driver !== "antigravity") return false;
  const session = projection?.providerSessions.findLast((item) => item.providerInstanceId === instanceId);
  return session?.capabilities.turns.supportsNativeGoals === true;
}

/**
 * The predicted next prompt to offer, while the run that produced it is the
 * thread's latest and completed (upstream client-runtime
 * `offeredPromptSuggestion`). A run cancelled before it started (a queued
 * message withdrawn) doesn't count: the last run that started stands.
 */
export function offeredPromptSuggestion(
  suggestion: { readonly runId: string; readonly text: string } | null | undefined,
  runs: ReadonlyArray<{ readonly id: string; readonly status: string; readonly startedAt: unknown }> | undefined,
): string | undefined {
  if (!suggestion || !runs) return undefined;
  const latest = runs.at(-1);
  const run =
    latest?.status === "cancelled" && latest.startedAt === null
      ? runs.findLast((candidate) => candidate.startedAt !== null)
      : latest;
  return run?.id === suggestion.runId && run.status === "completed" ? suggestion.text : undefined;
}
