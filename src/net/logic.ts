import path from "node:path";
import type {
  OrchestrationProjectShell,
  OrchestrationThreadShell,
} from "../../vendor/t3code/contracts/orchestration.js";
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

export function deriveThreadState(
  thread: OrchestrationThreadShell,
): { readonly state: ThreadState; readonly detail?: string; readonly runningSince?: string } {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return { state: "blocked" };
  if (thread.session?.status === "error") {
    return thread.session.lastError
      ? { state: "error", detail: thread.session.lastError }
      : { state: "error" };
  }
  if (thread.session?.status === "running" || thread.latestTurn?.state === "running") {
    const runningSince = thread.latestTurn?.startedAt ?? thread.latestTurn?.requestedAt;
    return runningSince ? { state: "running", runningSince } : { state: "running" };
  }
  if (thread.latestTurn?.state === "error") return { state: "error" };
  return { state: "ready" };
}
