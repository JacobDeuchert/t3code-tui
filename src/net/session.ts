import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/unstable/rpc/RpcClient";
import * as RpcSerialization from "effect/unstable/rpc/RpcSerialization";
import * as Socket from "effect/unstable/socket/Socket";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ClientOrchestrationCommand,
  type OrchestrationProjectShell,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamItem,
  type OrchestrationThread,
  type OrchestrationThreadStreamItem,
  type TurnId,
} from "../../vendor/t3code/contracts/index.js";
import { applyShellStreamEvent } from "../../vendor/t3code/client-runtime/shellReducer.js";
import { applyThreadDetailEvent } from "../../vendor/t3code/client-runtime/threadReducer.js";
import { getLatestThreadForProject } from "../../vendor/t3code/client-runtime/threadSort.js";
import {
  deriveThreadState,
  findProjectForWorkspace,
  normalizeWorkspacePath,
  resolveModel,
  truncateThreadTitle,
} from "./logic.js";
import { TuiRpcGroup, type TuiServerConfig } from "./rpc.js";
import type { ConnectOptions, NetEvents, Session } from "./types.js";
import { activityToWorkLogLine } from "./worklog.js";

const CREDENTIAL_ERROR =
  "credential expired/invalid — run: t3 auth session issue --token-only > ~/.config/t3code-tui/token";

type Dispatch = (command: ClientOrchestrationCommand) => Promise<unknown>;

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

function isUnreachable(error: unknown): boolean {
  const text = errorMessage(error).toLowerCase();
  return (
    text.includes("econnrefused") ||
    text.includes("connection refused") ||
    text.includes("fetch failed") ||
    text.includes("websocket") ||
    text.includes("socketerror")
  );
}

async function socketUrl(serverUrl: string, token: string): Promise<string> {
  const ticketUrl = new URL("/api/auth/websocket-ticket", serverUrl);
  const response = await fetch(ticketUrl, {
    method: "POST",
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
  return url.toString();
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
  let activeDispatch: Dispatch | undefined;
  let activeSubscribeThread: ((id: ThreadId) => void) | undefined;
  let activeThreadFiber: Fiber.Fiber<void, unknown> | undefined;
  let shellSnapshot: OrchestrationShellSnapshot | undefined;
  let threadDetail: OrchestrationThread | undefined;
  let project: OrchestrationProjectShell | undefined;
  let threadId: ThreadId | undefined;
  let shellSequence: number | undefined;
  let threadSequence: number | undefined;
  let config: TuiServerConfig | undefined;
  let generation = 0;
  const ownMessageIds = new Set<string>();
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

  const emitShellState = () => {
    if (!threadId || !shellSnapshot) return;
    const shell = shellSnapshot.threads.find((item) => item.id === threadId);
    if (!shell) return;
    const derived = deriveThreadState(shell);
    events.onState(derived.state, derived.detail, derived.runningSince);
  };

  const handleShellItem = (item: OrchestrationShellStreamItem) => {
    if (item.kind === "synchronized") return;
    if (item.kind === "snapshot") {
      shellSnapshot = item.snapshot;
      shellSequence = item.snapshot.snapshotSequence;
    } else {
      if (shellSequence !== undefined && item.sequence <= shellSequence) return;
      if (!shellSnapshot) return;
      shellSnapshot = applyShellStreamEvent(shellSnapshot, item);
      shellSequence = item.sequence;
    }
    notifyShell();
    emitShellState();
  };

  const emitContextWindow = (activity: { kind: string; payload: unknown }) => {
    if (activity.kind !== "context-window.updated") return false;
    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as { usedTokens?: unknown; maxTokens?: unknown })
        : undefined;
    if (typeof payload?.usedTokens !== "number" || !Number.isFinite(payload.usedTokens)) {
      return true; // it was a context-window activity, just unusable
    }
    const maxTokens =
      typeof payload.maxTokens === "number" && Number.isFinite(payload.maxTokens)
        ? payload.maxTokens
        : undefined;
    events.onContextWindow(payload.usedTokens, maxTokens);
    return true;
  };

  const handleThreadItem = (item: OrchestrationThreadStreamItem) => {
    if (item.kind === "synchronized") return;
    if (item.kind === "snapshot") {
      threadDetail = item.snapshot.thread;
      threadSequence = item.snapshot.snapshotSequence;
      events.onTitle(threadDetail.title);
      for (const message of threadDetail.messages) {
        if (message.role === "user") {
          if (!ownMessageIds.delete(message.id)) events.onUserMessage(message.id, message.text);
        } else if (message.role === "assistant") {
          events.onAssistantMessage(message.id, message.text, false);
        }
      }
      // Replay only the newest context-window snapshot so reattach shows usage.
      for (let i = threadDetail.activities.length - 1; i >= 0; i -= 1) {
        const activity = threadDetail.activities[i];
        if (activity && emitContextWindow(activity)) break;
      }
      return;
    }
    const event = item.event;
    if (threadSequence !== undefined && event.sequence <= threadSequence) return;
    threadSequence = event.sequence;
    if (!threadDetail) return;
    const previousTitle = threadDetail.title;
    const reduced = applyThreadDetailEvent(threadDetail, event);
    if (reduced.kind === "updated") threadDetail = reduced.thread;
    if (reduced.kind === "deleted") threadDetail = undefined;

    if (event.type === "thread.message-sent") {
      const message = event.payload;
      if (message.role === "user") {
        if (!ownMessageIds.delete(message.messageId)) {
          events.onUserMessage(message.messageId, message.text);
        }
      } else if (message.role === "assistant") {
        if (message.streaming) {
          events.onAssistantMessage(message.messageId, message.text, true);
        } else {
          const full = threadDetail?.messages.find((entry) => entry.id === message.messageId)?.text;
          events.onAssistantMessage(message.messageId, full ?? message.text, false);
        }
      }
    } else if (event.type === "thread.activity-appended") {
      if (!emitContextWindow(event.payload.activity)) {
        const providerItemId = event.metadata.providerItemId;
        const workLogLine = activityToWorkLogLine(
          event.payload.activity,
          providerItemId !== undefined ? { providerItemId: String(providerItemId) } : undefined,
        );
        if (workLogLine) {
          events.onActivity(workLogLine.key, workLogLine.line, workLogLine.tone, workLogLine.body);
        }
      }
    }
    if (threadDetail && threadDetail.title !== previousTitle) events.onTitle(threadDetail.title);
  };

  async function ensureProject(dispatch: Dispatch): Promise<OrchestrationProjectShell> {
    const existing = shellSnapshot
      ? findProjectForWorkspace(shellSnapshot.projects, cwdCandidates)
      : undefined;
    if (existing) return existing;

    const command: ClientOrchestrationCommand = {
      type: "project.create",
      commandId: CommandId.make(randomUUID()),
      projectId: ProjectId.make(randomUUID()),
      title: path.basename(normalizeWorkspacePath(opts.cwd)) || "Project",
      workspaceRoot: normalizeWorkspacePath(opts.cwd),
      createWorkspaceRootIfMissing: true,
      defaultModelSelection: null,
      createdAt: new Date().toISOString(),
    };
    try {
      await dispatch(command);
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
      const dispatch: Dispatch = (command) =>
        Effect.runPromise(client["orchestration.dispatchCommand"](command));
      activeDispatch = dispatch;
      activeSubscribeThread = (id) => {
        activeThreadFiber?.interruptUnsafe();
        const input =
          threadSequence === undefined ? { threadId: id } : { threadId: id, afterSequence: threadSequence };
        activeThreadFiber = Effect.runFork(
          client["orchestration.subscribeThread"](input).pipe(
            Stream.runForEach((item) => Effect.sync(() => handleThreadItem(item))),
            Effect.onError(() =>
              Effect.sync(() => {
                if (generation === attemptGeneration) controller.abort();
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
        project = yield* Effect.tryPromise({
          try: () => ensureProject(dispatch),
          catch: (error) => error,
        });
        if (opts.continueThread && !threadId) {
          const latest = getLatestThreadForProject(shellSnapshot?.threads ?? [], project.id, "updated_at");
          if (!latest) throw new Error("no threads for this project — start one with plain t3t");
          threadId = latest.id;
        }
      }

      if (threadId) activeSubscribeThread(threadId);
      everConnected = true;
      readyResolve();
      emitShellState();
      yield* Fiber.join(shellFiber);
    }).pipe(Effect.scoped, Effect.provide(protocolLayer(url)));

    try {
      await Effect.runPromise(program, { signal: controller.signal });
    } finally {
      if (generation === attemptGeneration) {
        activeDispatch = undefined;
        activeSubscribeThread = undefined;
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
        events.onState("disconnected");
        currentAbort = new AbortController();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          currentAbort?.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        delay = Math.min(delay * 2, 10_000);
        continue;
      }
    }
  })();

  await ready;

  const reportDispatchError = (error: unknown) => events.onError(errorMessage(error));
  const enqueue = (work: () => Promise<void>) => {
    commandTail = commandTail.then(work, work).catch(reportDispatchError);
  };

  return {
    hasThread: () => threadId !== undefined,
    sendPrompt: (text) => {
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot send prompts");
        const dispatch = activeDispatch;
        if (!dispatch) throw new Error("not connected — prompt was not sent");
        if (!project || !config) throw new Error("session is not ready to send prompts");
        const first = threadId === undefined;
        const id = threadId ?? ThreadId.make(randomUUID());
        const messageId = MessageId.make(randomUUID());
        const selected = resolveModel(opts.modelChoice, project.defaultModelSelection, config);
        if (!selected) {
          throw new Error("no model available — pass --instance <id> --model <model>");
        }
        if (first && selected.automatic) events.onNote(`using model ${selected.label}`);
        ownMessageIds.add(messageId);
        const now = new Date().toISOString();
        const command: ClientOrchestrationCommand = {
          type: "thread.turn.start",
          commandId: CommandId.make(randomUUID()),
          threadId: id,
          message: { messageId, role: "user", text, attachments: [] },
          modelSelection: { instanceId: ProviderInstanceId.make(selected.instanceId), model: selected.model },
          runtimeMode: "full-access",
          interactionMode: "default",
          ...(first
            ? {
                titleSeed: truncateThreadTitle(text) || "New thread",
                bootstrap: {
                  createThread: {
                    projectId: project.id,
                    title: truncateThreadTitle(text) || "New thread",
                    modelSelection: {
                      instanceId: ProviderInstanceId.make(selected.instanceId),
                      model: selected.model,
                    },
                    runtimeMode: "full-access" as const,
                    interactionMode: "default" as const,
                    branch: null,
                    worktreePath: null,
                    createdAt: now,
                  },
                },
              }
            : {}),
          createdAt: now,
        };
        try {
          await dispatch(command);
        } catch (error) {
          ownMessageIds.delete(messageId);
          throw error;
        }
        if (first) {
          threadId = id;
          activeSubscribeThread?.(id);
        }
      });
    },
    interrupt: () => {
      enqueue(async () => {
        if (opts.readOnly) throw new Error("read-only session cannot interrupt turns");
        if (!threadId) return;
        const dispatch = activeDispatch;
        if (!dispatch) throw new Error("not connected — interrupt was not sent");
        const activeTurnId = shellSnapshot?.threads.find((item) => item.id === threadId)?.session
          ?.activeTurnId;
        await dispatch({
          type: "thread.turn.interrupt",
          commandId: CommandId.make(randomUUID()),
          threadId,
          ...(activeTurnId ? { turnId: activeTurnId as TurnId } : {}),
          createdAt: new Date().toISOString(),
        });
      });
    },
    close: async () => {
      closed = true;
      activeDispatch = undefined;
      activeSubscribeThread = undefined;
      activeThreadFiber?.interruptUnsafe();
      currentAbort?.abort();
      await supervisor;
    },
  };
}
