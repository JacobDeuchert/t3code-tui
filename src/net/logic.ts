import path from "node:path";
import * as DateTime from "effect/DateTime";
import type {
  OrchestrationProjectShell,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadShell,
} from "../../vendor/t3code/contracts/index.js";
import type { TuiOptionDescriptor, TuiServerConfig } from "./rpc.js";
import type { EffortState, ModelChoice, ThreadState } from "./types.js";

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

export function modelLabel(config: TuiServerConfig, instanceId: string, slug: string): string {
  const provider = config.providers.find((item) => item.instanceId === instanceId);
  const model = provider?.models.find((item) => item.slug === slug);
  return `${provider?.displayName ?? instanceId} / ${model?.name ?? slug}`;
}

type ThreadStateInput = Pick<
  OrchestrationV2ThreadShell,
  | "status"
  | "activityRunStatus"
  | "activityRunStartedAt"
  | "latestRunStartedAt"
  | "latestRunRequestedAt"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
  | "lastError"
>;

/** Mirrors upstream's agent-awareness phases (shared/agentAwareness.ts). */
export function deriveThreadState(
  thread: ThreadStateInput,
): { readonly state: ThreadState; readonly detail?: string; readonly runningSince?: string } {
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
    case "completed":
      // Subagents/monitors wake the agent again; a dev server left running does not.
      return backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
        ? running()
        : { state: "ready" };
    case "failed":
      return thread.lastError ? { state: "error", detail: thread.lastError } : { state: "error" };
    default:
      return { state: "ready" };
  }
}

function backgroundWorkHoldsCompletion(
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "kind">>,
): boolean {
  return tasks.some((task) => task.kind !== "command");
}

type LatestThreadInput = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "archivedAt" | "deletedAt" | "latestUserMessageAt" | "updatedAt"
>;

/** Upstream threadSort "updated_at" rule: latest user message, else updatedAt/createdAt. */
export function threadActivityMs(thread: LatestThreadInput): number {
  return DateTime.toEpochMillis(thread.latestUserMessageAt ?? thread.updatedAt);
}

/** Live (not archived/deleted) threads of a project, most recently active first. */
export function threadsForProject<T extends LatestThreadInput>(
  threads: readonly T[],
  projectId: string,
): T[] {
  return threads
    .filter(
      (thread) =>
        thread.projectId === projectId && thread.archivedAt === null && thread.deletedAt === null,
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

/** Upstream's reasoning select ids (client-runtime modelTraits REASONING_SELECT_DESCRIPTOR_IDS). */
const EFFORT_OPTION_IDS = ["reasoningEffort", "effort", "reasoning", "thinking"];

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
  return { optionId: descriptor.id, value, label, choices: choices.map((choice) => choice.id), stated };
}

/** Next choice after `current`, wrapping around. */
export function nextEffort(effort: EffortState): string {
  const index = effort.choices.indexOf(effort.value);
  return effort.choices[(index + 1) % effort.choices.length]!;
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
