import path from "node:path";
import * as DateTime from "effect/DateTime";
import type {
  OrchestrationProjectShell,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadShell,
} from "../../vendor/t3code/contracts/index.js";
import type { TuiServerConfig } from "./rpc.js";
import type { ModelChoice, ThreadState } from "./types.js";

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

function modelLabel(config: TuiServerConfig, instanceId: string, slug: string): string {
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
export function latestThreadForProject<T extends LatestThreadInput>(
  threads: readonly T[],
  projectId: string,
): T | undefined {
  let latest: T | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const thread of threads) {
    if (thread.projectId !== projectId || thread.archivedAt !== null || thread.deletedAt !== null) {
      continue;
    }
    const ms = DateTime.toEpochMillis(thread.latestUserMessageAt ?? thread.updatedAt);
    if (latest === undefined || ms > latestMs || (ms === latestMs && thread.id > latest.id)) {
      latest = thread;
      latestMs = ms;
    }
  }
  return latest;
}
