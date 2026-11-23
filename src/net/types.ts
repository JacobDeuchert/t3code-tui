/**
 * Boundary between src/net (Effect) and the rest of the app (plain TS).
 * Nothing outside src/net may import Effect; nothing in here does either.
 */

export type ThreadState = "ready" | "running" | "blocked" | "error" | "disconnected";

/** Mirrors upstream RuntimeMode: how much the agent may do without asking. */
export type PermissionMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export type ApprovalDecision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";

/** A pending tool/permission approval the user can answer from the TUI. */
export interface ApprovalRequest {
  requestId: string;
  /** "Run command", "Edit file", … */
  title: string;
  /** What exactly is asked for: the command line, the file, the MCP prompt. */
  detail: string | undefined;
  /** Why the provider asks, if it says. */
  reason: string | undefined;
  options: readonly { decision: ApprovalDecision; label: string; warning?: string }[];
}

export type ActivityTone = "tool" | "approval" | "error";

/** Present on lines that may fold with consecutive same-label calls ("Bash ×20"). */
export interface ActivityGroup {
  label: string;
  /** The line minus its label, e.g. " · git status …". */
  suffix: string;
  failed: boolean;
  running: boolean;
}

export interface NetEvents {
  /**
   * Session/turn state derived from shell + thread subscriptions.
   * `runningSince` (ISO) is the running turn's server-side start time.
   * `waitingOn` is set while the turn has ended but awaited background work
   * holds the thread ("Waiting · <task>"); `runningSince` is then the turn's end.
   */
  onState: (state: ThreadState, detail?: string, runningSince?: string, waitingOn?: string) => void;
  /**
   * Background work the thread left running (open shells, monitors, subagents),
   * e.g. "1 subagent, 2 shells"; undefined when none.
   */
  onBackgroundWork: (summary: string | undefined) => void;
  /** Assistant output. Streaming=true content is a delta to append; false replaces. */
  onAssistantMessage: (messageId: string, content: string, streaming: boolean) => void;
  /**
   * Live reasoning (full text so far) for item `key`. Only sent for live
   * updates, never when replaying history.
   */
  onReasoning: (key: string, text: string) => void;
  /** A user message (echoed from the event stream, e.g. history or another client). */
  onUserMessage: (messageId: string, content: string) => void;
  /**
   * Compact one-liner for a tool call / edit / shell activity. Lifecycle events
   * of one tool call share a `key` — the UI updates that line in place instead
   * of appending. Server bookkeeping (tone "info": checkpoints, context-window
   * updates) is filtered out before reaching the UI.
   */
  onActivity: (
    key: string,
    line: string,
    tone: ActivityTone,
    body?: readonly string[],
    group?: ActivityGroup,
  ) => void;
  /** Thread title changed (drives terminal title + herdr later). */
  onTitle: (title: string) => void;
  /** Latest provider context-window usage (from provider-turn token usage). */
  onContextWindow: (usedTokens: number, maxTokens?: number) => void;
  /**
   * When the latest turn's prompt cache goes cold (epoch ms); undefined when
   * unknown. `estimated` unless the server stated the expiry itself.
   */
  onPromptCache: (expiresAt: number | undefined, estimated: boolean) => void;
  /**
   * Model + reasoning effort the next prompt will use. `effort` is undefined
   * when the model has no effort setting.
   */
  onModel: (label: string, effort: EffortState | undefined) => void;
  /** The oldest approval waiting on the user; undefined once none is pending. */
  onApproval: (request: ApprovalRequest | undefined) => void;
  /**
   * Subagents of the attached thread worth showing below the status line:
   * those still working, those of the latest run, and the one being viewed.
   * Spawn order; empty when there are none.
   */
  onSubagents: (subagents: readonly SubagentInfo[]) => void;
  /** Non-fatal informational note for the transcript. */
  onNote: (text: string) => void;
  /** Fatal or user-actionable error. */
  onError: (text: string) => void;
}

export type SubagentStatus = "running" | "done" | "failed" | "stopped";

/** A subagent with its own child thread, which `Session.viewSubagent` can show. */
export interface SubagentInfo {
  /** The child thread's id. */
  threadId: string;
  title: string;
  status: SubagentStatus;
  /** Latest progress note from the provider, if any. */
  progress: string | undefined;
  /** Epoch ms; undefined until it started. */
  startedAt: number | undefined;
  /** Epoch ms; undefined while it runs. */
  completedAt: number | undefined;
  /**
   * Takes prompts: a T3-owned child (`delegate_task`). Provider-native ones
   * (Claude's Agent tool, …) can't receive messages, like upstream's web UI.
   */
  canMessage: boolean;
  /** "Provider / model" it runs on; undefined when the server doesn't say. */
  model?: string;
  /** Effort the subagent's model selection states, if any. */
  effort?: string;
}

export interface EffortState {
  /** Provider option id carrying it ("effort" for Claude, "reasoningEffort" for Codex, …). */
  optionId: string;
  value: string;
  label: string;
  /** Selectable values, in the server's order. */
  choices: readonly string[];
  /** Value already stored on the thread/selection, if any. */
  stated: string | undefined;
}

/** Config fallback for providers that report no prompt-cache lifetime; ms or undefined. */
export type PromptCacheTtlLookup = (key: {
  readonly model: string | undefined;
  readonly instanceId: string;
  readonly driver: string;
}) => number | undefined;

export interface ModelChoice {
  /** Provider instance id — the stable routing key. */
  instanceId: string;
  model: string;
  /** Display label, e.g. "claude-code / opus". */
  label: string;
}

/** A `[[favorites]]` entry from config: provider instance + model + optional effort. */
export interface Favorite {
  instanceId: string;
  model: string;
  effort?: string;
  label?: string;
}

/** One row of the `/model` picker. */
export interface ModelCandidate {
  favorite: Favorite;
  /** The favorite's label, else the server's "Provider / Model". */
  label: string;
  /** Effort the favorite applies, if any. */
  effort: string | undefined;
  /** Already what the next prompt uses. */
  current: boolean;
  /** Can't apply to this thread (e.g. no provider handoff); picking it starts a new thread. */
  needsNewThread?: string;
  /** Can't be used at all (unknown provider/model, provider disabled, …). */
  unavailable?: string;
}

/** One row of the resume picker. */
export interface ThreadCandidate {
  id: string;
  title: string;
  /** Epoch ms of the last user activity (upstream threadSort rule). */
  activeAt: number;
  state: ThreadState;
  /** Model label, e.g. "Claude / Opus 5". */
  model: string;
  /** Marked done (upstream: settledOverride === "settled"). */
  settled: boolean;
}

export interface ConnectOptions {
  serverUrl: string;
  token: string;
  /** Directory whose project this session belongs to. */
  cwd: string;
  /** Resume the most recent thread for this directory instead of drafting a new one. */
  continueThread: boolean;
  /** Attach to this thread (full id or unique prefix); any project. */
  resumeThreadId?: string;
  /**
   * Let the user choose among this directory's threads (most recent first).
   * Resolves with the chosen id; the caller handles cancel (e.g. by quitting).
   */
  pickThread?: (candidates: readonly ThreadCandidate[]) => Promise<string>;
  /** Required for new threads (prototype: no picker; from flags/config). */
  modelChoice?: ModelChoice;
  /** Initial reasoning effort (e.g. "high") for the next prompt; ignored if the model lacks one. */
  effort?: string;
  /** Prompt-cache lifetime for providers that don't report one. */
  promptCacheTtl?: PromptCacheTtlLookup;
  /** Internal diagnostics mode: subscribe/read config only; never resolve or create a project. */
  readOnly?: boolean;
  /**
   * Whether the user is looking at this session (terminal focus). Visits,
   * which mark the thread read on the server, are recorded only then.
   * Defaults to always.
   */
  viewing?: () => boolean;
}

/** An image to upload with a prompt. */
export interface PromptImage {
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** `data:<mimeType>;base64,…` */
  dataUrl: string;
}

export interface Session {
  /** Send a prompt. On a draft session this creates the thread (orchestration.launchThread). */
  sendPrompt: (text: string, images?: readonly PromptImage[]) => void;
  /** Other live threads of this session's project, most recent first. */
  listThreads: () => ThreadCandidate[];
  /** Detach from the current thread (it keeps running) and attach to another. */
  switchThread: (id: string) => void;
  /**
   * Detach and start a draft; the next prompt creates a new thread. With a
   * favorite, the draft launches with it instead of the configured model.
   */
  newThread: (favorite?: Favorite) => void;
  /** `favorites` as picker rows, checked against the server and this thread. */
  modelCandidates: (favorites: readonly Favorite[]) => ModelCandidate[];
  /**
   * Use `favorite` from the next prompt on. Callers check `modelCandidates`
   * first: an unavailable or needs-new-thread favorite is refused with a note.
   */
  setModel: (favorite: Favorite) => void;
  /** Advance the reasoning effort for the next prompt (wraps around). */
  cycleEffort: () => void;
  /** Permission mode the next prompt runs under; undefined until the server config is loaded. */
  permissionMode: () => PermissionMode | undefined;
  /** Change the permission mode: on the thread right away, or for the draft's launch. */
  setPermissionMode: (mode: PermissionMode) => void;
  /** Answer a pending approval request. */
  respondToApproval: (requestId: string, decision: ApprovalDecision) => void;
  /** Settle the attached thread (mark it done). */
  settle: () => void;
  /** Snooze the attached thread until `until`. */
  snooze: (until: Date) => void;
  /**
   * Show subagent `threadId`'s transcript in place of the thread's own, or
   * (undefined) go back to the thread. Callers reset the transcript first.
   * While viewing, prompts go to the subagent if it `canMessage`; the thread
   * keeps its state, approvals and status.
   */
  viewSubagent: (threadId: string | undefined) => void;
  /** Every subagent of the attached thread with a viewable child thread, spawn order. */
  allSubagents: () => SubagentInfo[];
  /** Interrupt the running turn. */
  interrupt: () => void;
  /** `viewing` changed: record a visit now if the user came back. */
  viewingChanged: () => void;
  /** Detach: close the socket, leave the agent running. */
  close: () => Promise<void>;
  /** True once the thread exists on the server (false while drafting). */
  hasThread: () => boolean;
  /** The attached thread; undefined while drafting. */
  currentThread: () => { id: string; title: string } | undefined;
}
