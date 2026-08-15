/**
 * Boundary between src/net (Effect) and the rest of the app (plain TS).
 * Nothing outside src/net may import Effect; nothing in here does either.
 */

export type ThreadState = "ready" | "running" | "blocked" | "error" | "disconnected";

export type ActivityTone = "tool" | "approval" | "error";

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
  onActivity: (key: string, line: string, tone: ActivityTone, body?: readonly string[]) => void;
  /** Thread title changed (drives terminal title + herdr later). */
  onTitle: (title: string) => void;
  /** Latest provider context-window usage (from context-window.updated activities). */
  onContextWindow: (usedTokens: number, maxTokens?: number) => void;
  /** Non-fatal informational note for the transcript. */
  onNote: (text: string) => void;
  /** Fatal or user-actionable error. */
  onError: (text: string) => void;
}

export interface ModelChoice {
  /** Provider instance id — the stable routing key. */
  instanceId: string;
  model: string;
  /** Display label, e.g. "claude-code / opus". */
  label: string;
}

export interface ConnectOptions {
  serverUrl: string;
  token: string;
  /** Directory whose project this session belongs to. */
  cwd: string;
  /** Resume the most recent thread for this directory instead of drafting a new one. */
  continueThread: boolean;
  /** Required for new threads (prototype: no picker; from flags/config). */
  modelChoice?: ModelChoice;
  /** Internal diagnostics mode: subscribe/read config only; never resolve or create a project. */
  readOnly?: boolean;
}

export interface Session {
  /** Send a prompt. On a draft session this creates the thread (bootstrap.createThread). */
  sendPrompt: (text: string) => void;
  /** Interrupt the running turn. */
  interrupt: () => void;
  /** Detach: close the socket, leave the agent running. */
  close: () => Promise<void>;
  /** True once the thread exists on the server (false while drafting). */
  hasThread: () => boolean;
}
