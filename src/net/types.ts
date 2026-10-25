/**
 * Boundary between src/net (Effect) and the rest of the app (plain TS).
 * Nothing outside src/net may import Effect; nothing in here does either.
 */

export type ThreadState = "ready" | "running" | "blocked" | "error" | "disconnected";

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
   */
  onState: (state: ThreadState, detail?: string, runningSince?: string) => void;
  /** Assistant output. Streaming=true content is a delta to append; false replaces. */
  onAssistantMessage: (messageId: string, content: string, streaming: boolean) => void;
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
   * Model + reasoning effort the next prompt will use. `effort` is undefined
   * when the model has no effort setting.
   */
  onModel: (label: string, effort: EffortState | undefined) => void;
  /** Non-fatal informational note for the transcript. */
  onNote: (text: string) => void;
  /** Fatal or user-actionable error. */
  onError: (text: string) => void;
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

export interface ModelChoice {
  /** Provider instance id — the stable routing key. */
  instanceId: string;
  model: string;
  /** Display label, e.g. "claude-code / opus". */
  label: string;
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
  /** Internal diagnostics mode: subscribe/read config only; never resolve or create a project. */
  readOnly?: boolean;
}

export interface Session {
  /** Send a prompt. On a draft session this creates the thread (orchestration.launchThread). */
  sendPrompt: (text: string) => void;
  /** Other live threads of this session's project, most recent first. */
  listThreads: () => ThreadCandidate[];
  /** Detach from the current thread (it keeps running) and attach to another. */
  switchThread: (id: string) => void;
  /** Detach and start a draft; the next prompt creates a new thread. */
  newThread: () => void;
  /** Advance the reasoning effort for the next prompt (wraps around). */
  cycleEffort: () => void;
  /** Interrupt the running turn. */
  interrupt: () => void;
  /** Detach: close the socket, leave the agent running. */
  close: () => Promise<void>;
  /** True once the thread exists on the server (false while drafting). */
  hasThread: () => boolean;
}
