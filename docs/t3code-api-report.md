# t3code API integration report (for a minimal external TypeScript client)

> **Superseded (2026-10-03):** this describes the V1 orchestration protocol. t3code moved to
> orchestration V2 (`de34391427`); see PLAN.md "Server integration" and `src/net/` for the
> current wire contract.

Source repo: `/home/dev/src/github/t3code` (read-only research; nothing modified).
All paths below are absolute. Effect version everywhere: **`effect@4.0.0-beta.103`** (v4 beta — RPC lives under `effect/unstable/rpc`, sockets under `effect/unstable/socket`).

---

## 1. RPC contract — `packages/contracts/src/orchestration.ts` + `rpc.ts`

### 1.1 Method names

`/home/dev/src/github/t3code/packages/contracts/src/orchestration.ts` (lines 25–33):

```ts
export const ORCHESTRATION_WS_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  searchThreads: "orchestration.searchThreads",
  getArchivedShellSnapshot: "orchestration.getArchivedShellSnapshot",
  subscribeShell: "orchestration.subscribeShell",
  subscribeThread: "orchestration.subscribeThread",
} as const;
```

### 1.2 Rpc definitions (payload/success/error/stream)

Defined in `/home/dev/src/github/t3code/packages/contracts/src/rpc.ts` with `Rpc.make` from `effect/unstable/rpc/Rpc` and merged into one `RpcGroup.make(...)` export `WsRpcGroup` (line 786). The orchestration entries (rpc.ts lines 681–735):

| Rpc export | tag | payload | success | error | stream |
|---|---|---|---|---|---|
| `WsOrchestrationDispatchCommandRpc` | `orchestration.dispatchCommand` | `ClientOrchestrationCommand` | `DispatchResult` (`{ sequence: NonNegativeInt }`) | `Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError])` | no |
| `WsOrchestrationSubscribeShellRpc` | `orchestration.subscribeShell` | `OrchestrationSubscribeShellInput` | `OrchestrationShellStreamItem` | `Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError])` | **yes** |
| `WsOrchestrationSubscribeThreadRpc` | `orchestration.subscribeThread` | `OrchestrationSubscribeThreadInput` | `OrchestrationThreadStreamItem` | `Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError])` | **yes** |
| `WsOrchestrationGetArchivedShellSnapshotRpc` | `orchestration.getArchivedShellSnapshot` | `Schema.Struct({})` | `OrchestrationShellSnapshot` | `Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError])` | no |
| `WsOrchestrationGetTurnDiffRpc` | `orchestration.getTurnDiff` | `OrchestrationGetTurnDiffInput` (`{threadId, fromTurnCount, toTurnCount, ignoreWhitespace?}`) | `ThreadTurnDiff` (`{threadId, fromTurnCount, toTurnCount, diff: string}`) | `Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError])` | no |
| `WsOrchestrationSearchThreadsRpc` | `orchestration.searchThreads` | `{query: 2..200 chars, limit?: 1..50}` | `{matches: OrchestrationThreadSearchMatch[]}` | `Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError])` | no |
| `WsServerGetConfigRpc` | `server.getConfig` | `Schema.Struct({})` | `ServerConfig` | `Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError])` | no |
| `WsServerProbeRpc` | `server.probe` | `{}` | `{}` | `EnvironmentAuthorizationError` | no |

All error classes are `Schema.TaggedErrorClass` with fields `{ message: TrimmedNonEmptyString, cause?: Schema.Defect() }` (orchestration.ts lines 1454–1493). `EnvironmentAuthorizationError` lives in `contracts/src/auth.ts`.

**Listing projects/threads:** there is no dedicated "list projects/threads" RPC on the orchestration group — the initial `snapshot` frame of `orchestration.subscribeShell` carries all non-archived projects + thread shells (`OrchestrationShellSnapshot`). Archived threads come from `orchestration.getArchivedShellSnapshot`. (There are also authenticated HTTP snapshot endpoints in `environmentHttp.ts` used for warm-start, but the WS stream alone is sufficient.)

**Provider instances/models:** come from `server.getConfig` → `ServerConfig.providers: ServerProviders` (see 1.9).

### 1.3 Subscription inputs (afterSequence resume)

orchestration.ts lines 483–517:

```ts
export const OrchestrationSubscribeShellInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
  requestCompletionMarker: Schema.optionalKey(Schema.Boolean),
});
export const OrchestrationSubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
  afterSequence: Schema.optionalKey(NonNegativeInt),
  requestCompletionMarker: Schema.optionalKey(Schema.Boolean),
});
```

Semantics (from doc comments): with `afterSequence` the server skips the initial snapshot frame and replays events after that sequence, then live events; overlapping events are deduped client-side by `sequence`. `requestCompletionMarker: true` asks for a `{kind:"synchronized"}` item after catch-up, before live events. Server support for the marker is advertised in `ServerConfig.shellResumeCompletionMarker` / `ServerConfig.threadResumeCompletionMarker` (`server.ts` lines 433–436).

### 1.4 Stream item shapes

```ts
// shell (orchestration.ts 447–481)
OrchestrationShellStreamItem = Union([
  { kind: "synchronized" },
  { kind: "snapshot", snapshot: OrchestrationShellSnapshot },
  OrchestrationShellStreamEvent, // one of:
  //  { kind:"project-upserted", sequence, project: OrchestrationProjectShell }
  //  { kind:"project-removed",  sequence, projectId }
  //  { kind:"thread-upserted",  sequence, thread: OrchestrationThreadShell }
  //  { kind:"thread-removed",   sequence, threadId }
]);

// thread (orchestration.ts 1297–1310)
OrchestrationThreadStreamItem = Union([
  { kind: "synchronized" },
  { kind: "snapshot", snapshot: OrchestrationThreadDetailSnapshot }, // { snapshotSequence, thread: OrchestrationThread }
  { kind: "event", event: OrchestrationEvent },
]);
```

### 1.5 Shell summary shape (incl. pending flags)

`OrchestrationThreadShell` (orchestration.ts 409–437) — key fields:

```ts
{
  id: ThreadId, projectId: ProjectId, title, modelSelection: ModelSelection,
  runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode,
  branch: string|null, worktreePath: string|null,
  latestTurn: OrchestrationLatestTurn|null,
  createdAt, updatedAt, archivedAt: string|null,
  settledOverride: "settled"|"active"|null, settledAt: string|null,
  snoozedUntil?: string|null, snoozedAt?: string|null,
  titleRegeneration?: { requestId: CommandId, startedAt } | null,
  session: OrchestrationSession|null,
  latestUserMessageAt: string|null,
  hasPendingApprovals: boolean,          // <— pending-approval flag
  hasPendingUserInput: boolean,          // <— pending-user-input flag
  hasActionableProposedPlan: boolean,
}
```

`OrchestrationShellSnapshot` = `{ snapshotSequence: NonNegativeInt, projects: OrchestrationProjectShell[], threads: OrchestrationThreadShell[], updatedAt }`.
`OrchestrationProjectShell` = `{ id, title, workspaceRoot, repositoryIdentity?: RepositoryIdentity|null, defaultModelSelection: ModelSelection|null, scripts: ProjectScript[], createdAt, updatedAt }`.

`OrchestrationSession` (272–282): `{ threadId, status: "idle"|"starting"|"running"|"ready"|"interrupted"|"stopped"|"error", providerName: string|null, providerInstanceId?: ProviderInstanceId, runtimeMode (default "full-access"), activeTurnId: TurnId|null, lastError: string|null, updatedAt }`.

`OrchestrationLatestTurn` (334–343): `{ turnId, state: "running"|"interrupted"|"completed"|"error", requestedAt, startedAt: null|iso, completedAt: null|iso, assistantMessageId: MessageId|null, sourceProposedPlan?: {threadId, planId} }`.

### 1.6 ModelSelection

orchestration.ts 64–115. **Wire/decoded shape:**

```ts
{ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString, options?: ProviderOptionSelections }
```

It is wrapped in a legacy-compat transform: encoded payloads that carry `{provider: "<driver-slug>", model}` (pre instance-split) are promoted to `{instanceId: provider, model}` on decode. On **encode** it emits `{ model, instanceId, options? }` — a plain JSON object; an external client can just send `{instanceId, model}`.
`ProviderOptionSelections` (`contracts/src/model.ts` 90–94) = union of canonical `Array<{id: string, value: string|boolean}>` and a legacy `Record<string,unknown>` form (normalized to the array on decode).
`ProviderInstanceId` (`contracts/src/providerInstance.ts` 82) = branded slug, pattern `/^[a-zA-Z][a-zA-Z0-9_-]*$/`, max 64 chars.

### 1.7 dispatchCommand payload — `ClientOrchestrationCommand`

Union (orchestration.ts 790–812) of 20 command structs; all carry `type` (literal), `commandId: CommandId` (branded non-empty string). The relevant ones:

**`project.create`** (`ProjectCreateCommand`, 525–534):

```ts
{
  type: "project.create",
  commandId: CommandId,
  projectId: ProjectId,          // CLIENT-GENERATED id
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  createWorkspaceRootIfMissing?: boolean,
  defaultModelSelection?: ModelSelection | null,
  createdAt: IsoDateTime,        // IsoDateTime is just Schema.String
}
```

The official client's auto-create helper (`client-runtime/src/operations/projects.ts` 211–227, `buildProjectCreateCommand`) sends `createWorkspaceRootIfMissing: true`, `defaultModelSelection: null`, `title: inferProjectTitleFromPath(workspaceRoot)`.

**`thread.turn.start`** — note there are TWO variants: `ThreadTurnStartCommand` (server-side, attachments = `ChatAttachment`) and `ClientThreadTurnStartCommand` (705–722, what `ClientOrchestrationCommand` actually uses; attachments = `UploadChatAttachment` with `dataUrl`). Shape:

```ts
{
  type: "thread.turn.start",
  commandId: CommandId,
  threadId: ThreadId,            // CLIENT-GENERATED for a new thread (see bootstrap)
  message: {
    messageId: MessageId,        // CLIENT-GENERATED
    role: "user",
    text: string,                // limit PROVIDER_SEND_TURN_MAX_INPUT_CHARS = 120_000
    attachments: UploadChatAttachment[],  // [] for text-only; image-only union
  },
  modelSelection?: ModelSelection,
  titleSeed?: TrimmedNonEmptyString,
  runtimeMode: "approval-required"|"auto-accept-edits"|"auto"|"full-access",  // required on client variant (no decoding default); DEFAULT_RUNTIME_MODE = "full-access"
  interactionMode: "default"|"plan",   // DEFAULT_PROVIDER_INTERACTION_MODE = "default"
  bootstrap?: ThreadTurnStartBootstrap,
  sourceProposedPlan?: { threadId: ThreadId, planId: string },
  createdAt: IsoDateTime,
}
```

**`bootstrap`** (658–682) — lazy thread creation:

```ts
ThreadTurnStartBootstrap = {
  createThread?: {
    projectId: ProjectId,
    title: TrimmedNonEmptyString,
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    branch: string | null,
    worktreePath: string | null,
    createdAt: IsoDateTime,
  },
  prepareWorktree?: {
    projectCwd: TrimmedNonEmptyString,
    baseBranch: TrimmedNonEmptyString,
    branch?: TrimmedNonEmptyString,
    startFromOrigin?: boolean,
  },
  runSetupScript?: boolean,
}
```

With `bootstrap.createThread`, the outer `threadId` is the id of the thread to create — the client mints it (UUID) and sends the first turn in one command.

**`thread.turn.interrupt`** (`ThreadTurnInterruptCommand`, 724–730):

```ts
{ type: "thread.turn.interrupt", commandId: CommandId, threadId: ThreadId, turnId?: TurnId, createdAt: IsoDateTime }
```

Also useful: `thread.approval.respond` `{commandId, threadId, requestId: ApprovalRequestId, decision: "accept"|"acceptForSession"|"decline"|"cancel", createdAt}`; `thread.user-input.respond` `{commandId, threadId, requestId, answers: Record<string,unknown>, createdAt}`; `thread.meta.update`, `thread.archive`, `thread.delete`, `thread.session.stop` (all `{commandId, threadId, ...}`).

Success of every dispatch: `DispatchResult = { sequence: NonNegativeInt }` (the event-store sequence the command landed at).

### 1.8 ThreadDetailEvent variants — `OrchestrationEvent`

orchestration.ts 1151–1295. Every event = `{ ...EventBaseFields, type: <literal>, payload: <payload schema> }` where:

```ts
EventBaseFields = {
  sequence: NonNegativeInt,
  eventId: EventId,
  aggregateKind: "project" | "thread",
  aggregateId: ProjectId | ThreadId,
  occurredAt: IsoDateTime,
  commandId: CommandId | null,
  causationEventId: EventId | null,
  correlationId: CommandId | null,   // CorrelationId = CommandId by design (line 148)
  metadata: { providerTurnId?, providerItemId?, adapterKey?, requestId?, ingestedAt? },
}
```

26 event types (`OrchestrationEventType`, 905–933): `project.created`, `project.meta-updated`, `project.deleted`, `thread.created`, `thread.deleted`, `thread.archived`, `thread.unarchived`, `thread.settled`, `thread.unsettled`, `thread.snoozed`, `thread.unsnoozed`, `thread.meta-updated`, `thread.runtime-mode-set`, `thread.interaction-mode-set`, `thread.message-sent`, `thread.turn-start-requested`, `thread.turn-interrupt-requested`, `thread.approval-response-requested`, `thread.user-input-response-requested`, `thread.checkpoint-revert-requested`, `thread.reverted`, `thread.session-stop-requested`, `thread.session-set`, `thread.proposed-plan-upserted`, `thread.turn-diff-completed`, `thread.activity-appended`.

The streaming-critical payload, **`thread.message-sent`** (`ThreadMessageSentPayload`, 1055–1065):

```ts
{
  threadId, messageId, role: "user"|"assistant"|"system",
  text: string,                 // when streaming=true this is a DELTA to append
  attachments?: ChatAttachment[],
  turnId: TurnId | null,
  streaming: boolean,           // true → append text; false → final/replace
  createdAt, updatedAt,
}
```

Other payloads the TUI needs: `thread.session-set` `{threadId, session: OrchestrationSession}`; `thread.activity-appended` `{threadId, activity: {id: EventId, tone: "info"|"tool"|"approval"|"error", kind, summary, payload: unknown, turnId, sequence?, createdAt}}` (approval/user-input requests surface here with `metadata.requestId`); `thread.turn-diff-completed` `{threadId, turnId, checkpointTurnCount, checkpointRef, status: "ready"|"missing"|"error", files: [{path, kind, additions, deletions}], assistantMessageId, completedAt}`; `thread.created`, `thread.meta-updated`, `thread.turn-interrupt-requested` `{threadId, turnId?, createdAt}`.

### 1.9 Provider instances/models — `ServerConfig`

`/home/dev/src/github/t3code/packages/contracts/src/server.ts`:

- `ServerConfig` (420–438): `{ environment: ExecutionEnvironmentDescriptor, auth, cwd, keybindingsConfigPath, keybindings, issues, providers: ServerProviders, availableEditors, observability, settings: ServerSettings, shellResumeCompletionMarker?, threadResumeCompletionMarker? }`.
- `ServerProvider` (161–198): `{ instanceId: ProviderInstanceId, driver: ProviderDriverKind, displayName?, accentColor?, badgeLabel?, enabled: boolean, installed: boolean, version: string|null, status: "ready"|"warning"|"error"|"disabled", auth: {status: "authenticated"|"unauthenticated"|"unknown", type?, label?, email?}, checkedAt, availability?: "available"|"unavailable", unavailableReason?, models: ServerProviderModel[], slashCommands: [], skills: [], ... }`.
- `ServerProviderModel` (64–74): `{ slug, name, shortName?, subProvider?, isCustom: boolean, isDefault?: boolean, isLegacy?: boolean, capabilities: ModelCapabilities|null }`.
- `ServerProviders = ForwardCompatibleArray(ServerProvider)` — decode drops elements that fail instead of failing the payload (baseSchemas.ts 32–46). Helper `isProviderAvailable(snapshot)` treats absent `availability` as available.

So: to pick a model for `ModelSelection`, call `server.getConfig`, take `providers[]`, pick `instanceId` + a `models[].slug`.

---

## 2. Connection: Effect RpcClient over WebSocket

### 2.1 Modules

- `/home/dev/src/github/t3code/packages/client-runtime/src/rpc/protocol.ts` — the whole thing:

```ts
import { WsRpcGroup } from "@t3tools/contracts";
import { RpcClient } from "effect/unstable/rpc";
export const makeWsRpcProtocolClient = RpcClient.make(WsRpcGroup);
```

- `/home/dev/src/github/t3code/packages/client-runtime/src/rpc/session.ts` — builds the protocol layer per connection. Key facts (lines 68–150):
  - Imports: `RpcClient` from `effect/unstable/rpc/RpcClient`, `RpcSerialization` from `effect/unstable/rpc/RpcSerialization`, `Socket` from `effect/unstable/socket/Socket`.
  - **Serialization: `RpcSerialization.layerJson`** (line 108) — plain JSON, NOT ndjson, NOT msgpack.
  - Socket: `Socket.layerWebSocket(connection.socketUrl, { openTimeout: "15 seconds" })` provided with `Socket.WebSocketConstructor` (web/mobile use `Socket.layerWebSocketConstructorGlobal`; a Node TUI can provide `globalThis.WebSocket` on Node ≥22 or `ws`).
  - Protocol: `RpcClient.makeProtocolSocket({ retryTransientErrors: false, retryPolicy: Schedule.recurs(0) })` → `Layer.effect(RpcClient.Protocol, ...)`; reconnection is handled by the app's own supervisor, not by the protocol.
  - `RpcClient.ConnectionHooks` used only for `onConnect`/`onDisconnect` (both exist upstream).
  - After connect it eagerly calls `client["server.getConfig"]({})` (cached) as the readiness/initial-sync probe; keepalive probe = `server.probe` if `config.environment.capabilities.connectionProbe === true`, else `server.getConfig`.
- `/home/dev/src/github/t3code/packages/client-runtime/src/rpc/client.ts` — typed wrappers `request(tag, input)` / `subscribe(tag, input)` / `subscribeDynamic(tag, makeInput, {onExpectedFailure, retryExpectedFailureAfter, resubscribe})` over the current session; treats `RpcClientError` causes as transport loss and waits for the next session (lines 226–247).
- Ticket fetch: `/home/dev/src/github/t3code/packages/client-runtime/src/rpc/http.ts` uses `HttpApiClient.make(EnvironmentHttpApi, {baseUrl})` from `effect/unstable/httpapi/HttpApiClient` + `FetchHttpClient` from `effect/unstable/http`. (A minimal client can use raw `fetch` instead.)

### 2.2 Minimal external client sketch

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/unstable/rpc/RpcClient";
import * as RpcSerialization from "effect/unstable/rpc/RpcSerialization";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import * as Socket from "effect/unstable/socket/Socket";
// vendored contracts (see §7). You do NOT need the full WsRpcGroup —
// routing is by tag string, so a subset group works:
import {
  WsOrchestrationDispatchCommandRpc, WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc, WsServerGetConfigRpc,
} from "./vendored/rpc.ts";

const TuiRpcGroup = RpcGroup.make(
  WsServerGetConfigRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
);

// 1) bearer → ws ticket → socket URL
async function resolveSocketUrl(httpBaseUrl: string, bearerToken: string) {
  const res = await fetch(new URL("/api/auth/websocket-ticket", httpBaseUrl), {
    method: "POST",
    headers: { authorization: `Bearer ${bearerToken}` },
  });
  const { ticket } = await res.json(); // { ticket, expiresAt } — ticket TTL 5 min
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.searchParams.set("wsTicket", ticket);
  return url.toString();
}

// 2) protocol + client
const makeClientLayer = (socketUrl: string) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({ retryTransientErrors: false, retryPolicy: Schedule.recurs(0) }),
  ).pipe(
    Layer.provide(Layer.mergeAll(
      Socket.layerWebSocket(socketUrl, { openTimeout: "15 seconds" }).pipe(
        Layer.provide(Socket.layerWebSocketConstructorGlobal), // Node 22+ global WebSocket
      ),
      RpcSerialization.layerJson,
    )),
  );

const program = Effect.gen(function* () {
  const client = yield* RpcClient.make(TuiRpcGroup);
  const config = yield* client["server.getConfig"]({});
  yield* client["orchestration.subscribeShell"]({}).pipe(
    Stream.runForEach((item) => Effect.log(item.kind)),
  );
});
// Effect.scoped(program).pipe(Effect.provide(makeClientLayer(socketUrl)), Effect.runPromise)
```

Notes: streamed rpcs return `Stream`; unary return `Effect`. The client method map is keyed by the tag strings (`client["orchestration.dispatchCommand"](command)`). The protocol has a built-in ping every 5s with a pong-timeout that fails the socket (RpcClient.js `makePinger`).

---

## 3. threadReducer

- Path: `/home/dev/src/github/t3code/packages/client-runtime/src/state/threadReducer.ts` (600 lines; tests in `threadReducer.test.ts`).
- Exports: `applyThreadDetailEvent(thread: OrchestrationThread, event: OrchestrationEvent): ThreadDetailReducerResult` and type `ThreadDetailReducerResult = {kind:"updated", thread} | {kind:"deleted"} | {kind:"unchanged"}`.
- State it maintains: a single `OrchestrationThread` (the contract type — `{id, projectId, title, modelSelection, runtimeMode, interactionMode, branch, worktreePath, latestTurn, createdAt, updatedAt, archivedAt, settledOverride, settledAt, snoozedUntil?, snoozedAt?, titleRegeneration?, deletedAt, messages[], proposedPlans[], activities[], checkpoints[], session}`). Pure function; forward-compatible (unknown event types → `unchanged`).
- Key logic worth knowing:
  - `thread.message-sent`: if the messageId already exists and `streaming === true`, **appends** `payload.text` to the existing text (`` `${entry.text}${message.text}` ``, line 254); `streaming === false` replaces text (or keeps existing when final text is empty) and stamps `updatedAt`. New ids are appended. It also derives `latestTurn` state (a non-streaming assistant message settles the turn only when the session is not still running that turn, lines 272–305) and rebinds checkpoint `assistantMessageId`.
  - `thread.session-set` is the authoritative turn-end signal (running→idle/ready = completed, →error = error, →interrupted/stopped = interrupted; helper `settledTurnStateForSessionStatus`).
  - `thread.reverted` prunes checkpoints/messages/plans/activities to retained turnIds.
- Imports (vendoring surface): only `effect/Function` (pipe), `effect/Array`, `effect/Order`, and **type-only** imports from `@t3tools/contracts` (`MessageId, OrchestrationCheckpointSummary, OrchestrationEvent, OrchestrationLatestTurn, OrchestrationMessage, OrchestrationSession, OrchestrationThread, OrchestrationThreadActivity, TurnId`). So it vendors with just `effect` + the contracts types.
- Companion shell reducer: `/home/dev/src/github/t3code/packages/client-runtime/src/state/shellReducer.ts` — `applyShellStreamEvent(snapshot, event)`, drops events with `event.sequence <= snapshot.snapshotSequence` and bumps `snapshotSequence` (the sequence-dedupe rule). The thread-side consumer (`state/threads.ts` lines 182–299) keeps a separate `lastSequence` ref, ignores `item.event.sequence <= lastSequence`, applies snapshots by resetting `lastSequence = snapshot.snapshotSequence`, and passes `afterSequence: lastSequence` on resubscribe (plus `requestCompletionMarker: true` when `config.threadResumeCompletionMarker === true`).

---

## 4. threadSort.ts

Path: `/home/dev/src/github/t3code/packages/client-runtime/src/state/threadSort.ts`.

Exports: `ThreadSortInput`, `toSortableTimestamp`, `getThreadSortTimestamp`, `sortThreads`, `getLatestThreadForProject`.

Exact rule:
- Sort key for `"updated_at"` order (the default, `DEFAULT_SIDEBAR_THREAD_SORT_ORDER = "updated_at"` in `contracts/src/settings.ts`): `latestUserMessageAt` if parseable → else max `createdAt` over `messages` with `role === "user"` → else first parseable of `updatedAt`, `createdAt` → else `-Infinity`. For `"created_at"` order: first parseable of `createdAt`, `updatedAt`.
- `sortThreads` sorts by `{ timestamp: Order.flip(Order.Number), id: Order.flip(Order.String) }` — i.e. **newest timestamp first, ties broken by id descending**.
- **Latest thread for a project** (the "pick the latest thread" rule):

```ts
export function getLatestThreadForProject(threads, projectId, sortOrder) {
  return sortThreads(
    threads.filter((thread) => thread.projectId === projectId && thread.archivedAt === null),
    sortOrder,
  )[0] ?? null;
}
```

(filters to the project, excludes archived, takes the head of the sort above.)

Its only imports: type `ProjectId` from `@t3tools/contracts`, types `SidebarProjectSortOrder`/`SidebarThreadSortOrder` from `@t3tools/contracts/settings` (literal unions `"updated_at"|"created_at"(|"manual")`), and `effect/Array` + `effect/Order`.

---

## 5. Effect pinning and the patch

- Catalog (`/home/dev/src/github/t3code/pnpm-workspace.yaml`): `effect: 4.0.0-beta.103`; all `@effect/*` also `4.0.0-beta.103` (`@effect/atom-react`, `@effect/platform-bun`, `@effect/platform-node`, `@effect/platform-node-shared`, `@effect/sql-pg`, `@effect/sql-sqlite-bun`, `@effect/vitest`, `@effect/openapi-generator`); plus `@effect/tsgo 0.13.2`. `overrides` force `effect: "catalog:"` everywhere; lockfile confirms `effect@4.0.0-beta.103` with a patch hash.
- Both `contracts` and `client-runtime` depend only on `effect` (`"effect": "catalog:"` in their package.json) — no `@effect/platform-*` needed for the client path (RPC/Socket/HttpApi all live under `effect/unstable/*` in v4).
- Patch: `/home/dev/src/github/t3code/patches/effect@4.0.0-beta.103.patch` (registered in `patchedDependencies`). It contains:
  1. `dist/unstable/ai/McpServer.js` — adds a DELETE session route (server-only, MCP).
  2. `dist/unstable/rpc/RpcClient.{js,d.ts}` — adds a new `RequestHooks` service (onRequestStart/Chunk/Exit/Interrupt) and optional `onPing`/`onPong`/`onPingTimeout` on `ConnectionHooks`.
- **Is the patch needed client-side?** No. I grepped the whole repo: nothing imports `RpcClient.RequestHooks` or uses `onPing`/`onPong`/`onPingTimeout`; the only `ConnectionHooks` consumer is `client-runtime/src/rpc/session.ts`, which uses only `onConnect`/`onDisconnect` — both exist in unpatched upstream. The patch does not change the wire protocol. A minimal external client can use stock `effect@4.0.0-beta.103`. (Caveat: it's a beta; pin the exact version to match the server's schema/RPC framing.)

---

## 6. Auth

- **Route:** `POST /api/auth/websocket-ticket` — defined in `/home/dev/src/github/t3code/packages/contracts/src/environmentHttp.ts` lines 404–408:

```ts
HttpApiEndpoint.post("webSocketTicket", "/api/auth/websocket-ticket", {
  headers: OptionalBearerHeaders,
  success: AuthWebSocketTicketResult,
  error: [EnvironmentInternalError],
}).middleware(EnvironmentAuthenticatedAuth)
```

- **Request:** no body; header `authorization: Bearer <token>` (or `authorization: DPoP <accessToken>` + `dpop: <proof>` for the DPoP flow). See `issueRemoteWebSocketTicket` in `/home/dev/src/github/t3code/packages/client-runtime/src/authorization/remote.ts` lines 131–148 — exactly `` { authorization: `Bearer ${input.bearerToken}` } ``.
- **Response** (`contracts/src/auth.ts` 196–200):

```ts
AuthWebSocketTicketResult = Schema.Struct({ ticket: TrimmedNonEmptyString, expiresAt: Schema.DateTimeUtc });
```

- **Ticket TTL:** `DEFAULT_WEBSOCKET_TOKEN_TTL = Duration.minutes(5)` (`/home/dev/src/github/t3code/apps/server/src/auth/SessionStore.ts` line 404; bearer session default `DEFAULT_SESSION_TTL = Duration.days(30)` line 403). Fetch a fresh ticket per connection attempt.
- **WS URL:** `resolveRemoteWebSocketConnectionUrl` (remote.ts 171–191): take the ws base URL, if pathname is `""`/`"/"` set it to `/ws`, then `url.searchParams.set("wsTicket", issued.ticket)`. Server side reads query param `wsTicket` (`WEBSOCKET_TICKET_QUERY_PARAM = "wsTicket"`, `apps/server/src/auth/EnvironmentAuth.ts` line 502, verified in `authenticateWebSocketUpgrade` lines 941–958; falls back to the Authorization header when no ticket param).
- **CLI:** `t3 auth session issue` (`/home/dev/src/github/t3code/apps/server/src/cli/auth.ts` 162–194; bin name `t3` in `apps/server/package.json`). Nesting: `t3 auth session issue [--ttl ...] [--label ...] [--subject ...] [--token-only] [--json]`. It issues a session with `AuthAdministrativeScopes`. Output formatting in `/home/dev/src/github/t3code/apps/server/src/cliAuthFormat.ts` `formatIssuedSession`:
  - `--token-only`: prints **only** `` `${session.token}\n` `` (one line, the bearer token; logs are quieted via `quietLogs`).
  - `--json`: `{ sessionId, token, method, scopes, subject, client, expiresAt }` pretty-printed.
  - default: multi-line human text (`Issued bearer access token …` / `Token: …` / `Expires at: …`).

---

## 7. Vendoring dependency graph

Goal: `orchestration.ts` + the orchestration Rpc definitions + `threadReducer.ts` (+ `shellReducer.ts`, `threadSort.ts`). Files pulled in, all under `/home/dev/src/github/t3code/packages/contracts/src/` unless noted:

**Tier 1 — `orchestration.ts` direct imports:**
- `baseSchemas.ts` — branded ids (ThreadId, ProjectId, CommandId, EventId, MessageId, TurnId, ApprovalRequestId, CheckpointRef, ProviderItemId), `TrimmedString/TrimmedNonEmptyString`, `NonNegativeInt`, `IsoDateTime` (= `Schema.String`), `ForwardCompatibleArray`. Imports only `effect/*`. Leaf.
- `model.ts` — `ProviderOptionSelections` (+ ModelCapabilities, driver default tables). Imports `baseSchemas.ts`, `providerInstance.ts`, `effect/*`.
- `environment.ts` — `RepositoryIdentity` (used by `OrchestrationProject(Shell)` / `ProjectCreatedPayload`) plus `ExecutionEnvironmentDescriptor`. Imports only `baseSchemas.ts` + effect. Leaf-ish.
- `providerInstance.ts` — `ProviderInstanceId`, `ProviderDriverKind`, `defaultInstanceIdForDriver`. Imports only `baseSchemas.ts` + effect. Leaf.

So the closed set for the orchestration contract is exactly: **`orchestration.ts`, `baseSchemas.ts`, `model.ts`, `environment.ts`, `providerInstance.ts`** — 5 files, effect-only imports, zero server-only code (contracts package depends solely on `effect`).

**Tier 2 — Rpc definitions.** Do NOT vendor `rpc.ts` wholesale: it imports ~20 sibling modules (git, terminal, preview, server, settings, keybindings, …). Instead write your own ~40-line file with `Rpc.make`/`RpcGroup.make` reproducing only `WsOrchestrationDispatchCommandRpc`, `WsOrchestrationSubscribeShellRpc`, `WsOrchestrationSubscribeThreadRpc` (+ optionally `getArchivedShellSnapshot`, `getTurnDiff`, `searchThreads`) verbatim from rpc.ts lines 681–735. That needs `EnvironmentAuthorizationError` from `auth.ts` — it's a small `Schema.TaggedErrorClass`; copy just that class (or the few auth schemas: `AuthWebSocketTicketResult` too, from the same file) rather than all of `auth.ts` (auth.ts itself only imports baseSchemas + effect + `effect/unstable/httpapi/HttpApiSchema`, so vendoring it whole is also fine).
  - If you also want `server.getConfig` for model discovery, that pulls `server.ts` → `keybindings.ts`, `editor.ts`, `settings.ts`, `auth.ts` — all still effect-only, but a larger surface. Alternative: skip getConfig in v1, or decode only `providers` with a hand-written partial schema (JSON is plain; you can define your own loose `Schema.Struct({ providers: ForwardCompatibleArray(ServerProvider) , environment: ..., threadResumeCompletionMarker: optionalKey(Boolean), ... })` — the RPC success schema must match what you register client-side, so if you register a narrower success schema make sure it tolerates extra fields; Effect Schema structs ignore unknown keys on decode by default).

**Tier 3 — client-runtime pieces:**
- `state/threadReducer.ts` — imports effect + contracts **types only**. Vendors cleanly against the tier-1 set.
- `state/shellReducer.ts` — same (types `OrchestrationShellSnapshot`, `OrchestrationShellStreamEvent`).
- `state/threadSort.ts` — needs `ProjectId` type + `SidebarThreadSortOrder`/`SidebarProjectSortOrder` types; vendor the two literal-union types inline (2 lines) instead of `settings.ts`.

**Server-only code check:** none of the above imports anything from `apps/server`, Node, Bun, or `@effect/platform-*`. The contracts package's only dependency is `effect`. Note the contracts sources use `.ts` extension imports (`import ... from "./baseSchemas.ts"`) — keep `allowImportingTsExtensions`/bundler resolution in the TUI tsconfig.

---

## 8. commandId generation / idempotency

`/home/dev/src/github/t3code/packages/client-runtime/src/operations/commands.ts` — worth copying:

```ts
function commandId(input: { readonly commandId?: CommandId }) {
  return Effect.gen(function* () {
    if (input.commandId !== undefined) return input.commandId;
    const crypto = yield* Crypto.Crypto;           // effect/Crypto
    return yield* crypto.randomUUIDv4.pipe(Effect.orDie, Effect.map(CommandId.make));
  });
}
function timestampedCommandMetadata(input) {
  return Effect.all({
    commandId: commandId(input),
    createdAt: input.createdAt === undefined
      ? DateTime.now.pipe(Effect.map(DateTime.formatIso))   // effect/DateTime, ISO string
      : Effect.succeed(input.createdAt),
  });
}
```

- Pattern: every command helper (`startThreadTurn`, `interruptThreadTurn`, `createProject`, …) accepts an optional caller-supplied `commandId` so a retry can resend the **same** commandId; when absent it mints `randomUUIDv4`. `createdAt` = `DateTime.formatIso(now)`.
- The correlation contract: `CorrelationId = CommandId` (orchestration.ts 148) and every event carries `commandId`/`correlationId`, so the TUI can match its own dispatches to incoming events (e.g. find the turn started by its `thread.turn.start`).
- There is **no automatic retry loop** in client-runtime for dispatches — `request()` (rpc/client.ts 126–144) is single-shot against the current session and fails with `EnvironmentRpcUnavailableError` when disconnected. Idempotency is "reuse the commandId if you retry". (Server dedupe by commandId is implied by the design; the client contract is simply stable commandIds across retries.)
- Client-generated entity ids: `projectId`, `threadId`, `messageId` are all client-minted UUIDs (branded via `ProjectId.make(...)` etc.) — see `buildProjectCreateCommand` (operations/projects.ts 211) taking a caller `projectId`, and `ClientThreadTurnStartCommand` requiring `message.messageId`.
- Subscription resilience worth imitating (rpc/client.ts `subscribeDynamic`, 178–281): on a cause whose failures are all `RpcClientError` → log and wait for next session (don't fail the stream); on other expected failures → optional `onExpectedFailure` callback + `retryExpectedFailureAfter` (threads.ts uses 250 ms) then resubscribe with a fresh `afterSequence`.

---

## Appendix: end-to-end flow recap (verified against code)

1. Obtain bearer: `t3 auth session issue --token-only` on the server host (30-day default TTL).
2. `POST {httpBase}/api/auth/websocket-ticket` with `Authorization: Bearer <token>` → `{ticket, expiresAt}` (5-min TTL).
3. Connect `ws(s)://host/ws?wsTicket=<ticket>`; protocol = Effect RpcClient over `Socket.layerWebSocket` with `RpcSerialization.layerJson`.
4. `server.getConfig` `{}` → providers/models + `threadResumeCompletionMarker` capability.
5. `orchestration.subscribeShell` `{}` → `{kind:"snapshot"}` then upsert/remove events; fold with `applyShellStreamEvent`; pick latest thread per project with `getLatestThreadForProject` (updated_at order = latestUserMessageAt-first).
6. `orchestration.subscribeThread` `{threadId, afterSequence?, requestCompletionMarker?}` → snapshot/events; fold events with `applyThreadDetailEvent`; streaming assistant output arrives as repeated `thread.message-sent` events (`streaming:true` deltas, final `streaming:false`).
7. Send turns via `orchestration.dispatchCommand` with `thread.turn.start` (+ `bootstrap.createThread` for a brand-new thread, client-minted threadId/messageId/commandId); interrupt via `thread.turn.interrupt`; create projects via `project.create` (`createWorkspaceRootIfMissing: true`).
