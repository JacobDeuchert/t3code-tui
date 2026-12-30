/**
 * Boundary between src/net (Effect) and the rest of the app (plain TS).
 * Nothing outside src/net may import Effect; nothing in here does either.
 */

export interface BrowserTab {
  threadId: string;
  tabId: string;
  title: string;
  url: string;
}

export type ThreadState = "ready" | "running" | "blocked" | "error" | "disconnected";

/** Mirrors upstream RuntimeMode: how much the agent may do without asking. */
export type PermissionMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export type ApprovalDecision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";

/** A pending tool/permission approval the user can answer from the TUI. */
export interface ApprovalRequest {
  kind: "approval";
  requestId: string;
  /** "Run command", "Edit file", … */
  title: string;
  /** What exactly is asked for: the command line, the file, the MCP prompt. */
  detail: string | undefined;
  /** Why the provider asks, if it says. */
  reason: string | undefined;
  options: readonly { decision: ApprovalDecision; label: string; warning?: string }[];
}

/** One value a secret card asks for. */
export interface SecretInput {
  /** Key in the answer's values: the field name, or "" for a single-value card. */
  key: string;
  label: string;
  placeholder: string;
  /** Masked while typed; false for e.g. an email. */
  secret: boolean;
}

/** An agent asked for a secret (request_secret); the value never enters the thread. */
export interface SecretRequest {
  kind: "secret";
  /** The secret_request turn item's id. */
  requestId: string;
  title: string;
  reason: string;
  /** http(s) page where the user gets the value, if the agent named one. */
  url: string | undefined;
  /** Where the value ends up, e.g. "in a private file this agent's commands can read". */
  privacy: string;
  inputs: readonly SecretInput[];
}

export type SecretAnswer =
  | { type: "save"; values: Readonly<Record<string, string>> }
  | { type: "decline" };

export interface Question {
  id: string;
  header: string;
  question: string;
  options: readonly { label: string; description: string; value?: string }[];
  multiSelect: boolean;
  /** Whether a typed answer is accepted besides the options. */
  allowCustomAnswer: boolean;
}

/** The agent asked the user questions (AskUserQuestion & co.). */
export interface QuestionRequest {
  kind: "question";
  requestId: string;
  questions: readonly Question[];
  /** The provider takes no structured reply; Esc dismisses it. */
  dismissible: boolean;
}

/** Answers keyed by question id: an option value/label, several for multi-select, or typed text. */
export type QuestionAnswers = Readonly<Record<string, string | readonly string[]>>;

/** Something the TUI can only point at; answered in the T3 Code app. */
export interface UnsupportedRequest {
  kind: "unsupported";
  requestId: string;
  title: string;
  detail: string | undefined;
}

/** The oldest thing the agent is waiting on the user for. */
export type PendingRequest = ApprovalRequest | SecretRequest | QuestionRequest | UnsupportedRequest;

/** A page the agent showed the user with `html_render`. */
export interface HtmlRender {
  title: string;
  /** PNG of the page laid out `width` CSS pixels wide. */
  capture: (width: number) => Promise<Buffer>;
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

/** A provider goal set with `/goal`; mirrors upstream OrchestrationV2ProviderGoal. */
export interface GoalInfo {
  readonly objective: string;
  readonly status: "active" | "paused" | "blocked" | "usage_limited" | "budget_limited" | "complete";
  readonly tokensUsed?: number | undefined;
  readonly tokenBudget?: number | null | undefined;
  readonly timeUsedSeconds?: number | undefined;
  readonly checks?: number | undefined;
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
  /**
   * The thread's provider goal (`/goal`), undefined when none; `supported`
   * when the current provider runs `/goal` natively.
   */
  onGoal: (goal: GoalInfo | undefined, supported: boolean) => void;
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
  /** The agent showed an HTML page; sent once per tool call `key` or more, same content. */
  onHtmlRender?: (key: string, render: HtmlRender) => void;
  /** Thread title changed (drives terminal title + herdr later). */
  onTitle: (title: string) => void;
  onBrowserTabs?: (tabs: readonly BrowserTab[]) => void;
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
  /**
   * Skills the user can invoke as `$name` with the current provider in the
   * thread's workspace. Empty until loaded and for providers without skills.
   */
  onSkills?: (skills: readonly SkillInfo[]) => void;
  /**
   * The provider's predicted next prompt after the latest completed turn;
   * undefined when there is none (off, unsupported, or a newer turn started).
   */
  onPromptSuggestion?: (text: string | undefined) => void;
  /** The oldest request waiting on the user; undefined once none is pending. */
  onPendingRequest: (request: PendingRequest | undefined) => void;
  /**
   * Subagents of the attached thread worth showing below the status line:
   * those still working, those of the latest run, and the one being viewed.
   * Spawn order; empty when there are none.
   */
  onSubagents: (subagents: readonly SubagentInfo[]) => void;
  /** Non-fatal informational note for the transcript. */
  onNote: (text: string) => void;
  /**
   * The server has not been reached yet and the next attempt runs at
   * `retryAt` (epoch ms). Repeats until the first connection succeeds.
   */
  onWaitingForServer?: (retryAt: number) => void;
  /** Fatal or user-actionable error. */
  onError: (text: string) => void;
  /** Something happened in the open side chat (`Session.startSideChat`). */
  onSideChat: (event: SideChatEvent) => void;
  /** Shell updates continue after the side window closes. */
  onSideStatus?: (last: ThreadCandidate | undefined, running: number, blocked: number) => void;
}

/** A provider skill offered in the prompt's completion. */
export interface SkillInfo {
  name: string;
  description?: string;
}

/** What the side chat window shows; the main thread's events never come through here. */
export type SideChatEvent =
  | { type: "user"; messageId: string; text: string }
  | { type: "assistant"; messageId: string; text: string }
  | { type: "reasoning"; key: string; text: string }
  | { type: "activity"; key: string; line: string; tone: ActivityTone; body?: readonly string[] }
  /** `runningSince` is set (ISO, or "" when not stamped yet) while a turn runs. */
  | { type: "state"; runningSince: string | undefined }
  | { type: "request"; request: PendingRequest | undefined }
  | { type: "error"; text: string };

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
  /** Display label per entry of `choices`, same order. */
  choiceLabels: readonly string[];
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

export interface UsageSnapshot {
  providers: import("./rpc.js").TuiServerConfig["providers"] | undefined;
  summary: import("./rpc.js").UsageSummary | undefined;
}

export interface Session {
  getUsage: (days: number) => Promise<UsageSnapshot>;
  /** Send a prompt. On a draft session this creates the thread (orchestration.launchThread).
   * Resolves to whether the server took it; failures are reported as events. */
  sendPrompt: (text: string, images?: readonly PromptImage[]) => Promise<boolean>;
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
  /**
   * Make `favorite` what fresh threads fall back to in this session; returns
   * it labelled, or undefined while the server config isn't loaded.
   */
  setDefaultModel: (favorite: Favorite) => ModelChoice | undefined;
  /** Reasoning effort for the next prompt; undefined when the model has none (or config isn't loaded). */
  effort: () => EffortState | undefined;
  /** Use effort `value` (one of `effort().choices`) from the next prompt on. */
  setEffort: (value: string) => void;
  /** Permission mode the next prompt runs under; undefined until the server config is loaded. */
  permissionMode: () => PermissionMode | undefined;
  /** Change the permission mode: on the thread right away, or for the draft's launch. */
  setPermissionMode: (mode: PermissionMode) => void;
  /** Answer a pending approval request; `side` = the side chat's, not the thread's. */
  respondToApproval: (requestId: string, decision: ApprovalDecision, side?: boolean) => void;
  /**
   * Answer a secret request. Rejects with a message that never contains the
   * value, so the caller can show it and ask again.
   */
  answerSecret: (requestId: string, answer: SecretAnswer) => Promise<void>;
  /** Answer a pending question request; `side` = the side chat's. */
  answerQuestion: (requestId: string, answers: QuestionAnswers, side?: boolean) => void;
  /** Dismiss a question request the provider takes no structured reply for; `side` = the side chat's. */
  dismissQuestion: (requestId: string, side?: boolean) => void;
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
  /** Why a side chat can't start from the attached thread right now; undefined = it can. */
  sideChatUnavailable: () => string | undefined;
  /**
   * Start a side chat: a hidden fork of the attached thread that knows its
   * context, asked `text`. Its events arrive via `onSideChat`.
   */
  startSideChat: (text: string, images?: readonly PromptImage[]) => void;
  /**
   * Fork the attached thread at its latest stable point into a new, visible
   * thread; resolves with the fork's id. The server carries the context over.
   */
  forkThread: () => Promise<string>;
  /** The attached thread's side chats, most recently active first (`/side-resume`). */
  listSideChats: () => ThreadCandidate[];
  /** Subscribe to side chat `id` (default: the last one) again; false when there is none. */
  reopenSideChat: (id?: string) => boolean;
  /** Send a follow-up to the open side chat. */
  sendSidePrompt: (text: string, images?: readonly PromptImage[]) => void;
  /** Interrupt the side chat's running turn. */
  interruptSideChat: () => void;
  /** Stop following the side chat (it keeps running server-side; `reopenSideChat` shows it again). */
  closeSideChat: () => void;
  /** `viewing` changed: record a visit now if the user came back. */
  viewingChanged: () => void;
  /** Detach: close the socket, leave the agent running. */
  close: () => Promise<void>;
  /** True once the thread exists on the server (false while drafting). */
  hasThread: () => boolean;
  /** The attached thread; undefined while drafting. */
  currentThread: () => { id: string; title: string } | undefined;
}
