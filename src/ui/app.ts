import {
  type Component,
  isKeyRelease,
  type KeyId,
  Loader,
  Markdown,
  matchesKey,
  type OverlayHandle,
  ProcessTerminal,
  type SelectItem,
  type Terminal,
  Text,
  TuiMainScreen,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { BrowserTab } from "../net/types.js";
import { bold, colors, dim, editorTheme, formatActivity, markdownTheme } from "./theme.js";
import { Welcome, type WelcomeInfo } from "./welcome.js";
import { ActivityGroupLine } from "./activityGroup.js";
import { ThinkingLine } from "./thinking.js";
import { formatGoalLine } from "./goal.js";
import { HtmlRenderBlock } from "./htmlRender.js";
import type {
  ActivityGroup,
  ApprovalDecision,
  EffortState,
  GoalInfo,
  HtmlRender,
  ModelCandidate,
  PendingRequest,
  PermissionMode,
  PromptImage,
  QuestionAnswers,
  SecretAnswer,
  SideChatEvent,
  SubagentInfo,
  ThreadCandidate,
} from "../net/types.js";
import { PERMISSION_OPTIONS } from "./permission.js";
import { applyTerminalCapabilities } from "./terminal-caps.js";
import { ApprovalPrompt } from "./approval.js";
import { QuestionPrompt } from "./question.js";
import { SecretPrompt } from "./secret.js";
import { imagePathFromPaste, loadImageFile, readClipboard } from "./images.js";
import { formatLocation, type ProjectLocation } from "./location.js";
import { modelItems, Picker, threadItems } from "./picker.js";
import {
  type CompletableSkill,
  parseSlashCommand,
  slashCommandTypo,
  SlashCommandProvider,
  type SlashCommandInvocation,
} from "./commands.js";
import { SkillEditor } from "./skills.js";
import { copyWithClipboardTool, osc52 } from "./clipboard.js";
import { formatWake, type SnoozeOption, snoozePresets } from "./snooze.js";
import { formatDuration as formatElapsed, SubagentPanel } from "./subagents.js";
import { type SideChatHandlers, SideChatPanel, formatSideStatus } from "./sidechat.js";

export type SessionState =
  | "connecting"
  | "waiting"
  | "ready"
  | "running"
  | "blocked"
  | "error"
  | "disconnected";

export interface AppHandlers {
  /** `images` are those whose `[Image #n]` marker is still in the text, in order. */
  onSubmit: (text: string, images: PromptImage[]) => void;
  /** Shift+Enter: send, then go to the next thread. Without it the key adds a line. */
  onSubmitAndNext?: (text: string, images: PromptImage[]) => void;
  onInterrupt: () => void;
  /** A submitted prompt that was exactly a known slash command. */
  onCommand: (command: SlashCommandInvocation) => void;
  onQuit: () => void;
  /** The user answered the approval prompt. */
  onApprovalDecision: (requestId: string, decision: ApprovalDecision) => void;
  /** The user saved or declined a secret card; call `secretFailed` if it did not go through. */
  onSecretAnswer: (requestId: string, answer: SecretAnswer) => void;
  /** The user answered every question of a question request. */
  onQuestionAnswer: (requestId: string, answers: QuestionAnswers) => void;
  /** The user dismissed a question request that allows it. */
  onQuestionDismiss: (requestId: string) => void;
  /** Fired for a key registered via `bindKey`; the id is caller-defined. */
  onKeyAction?: (id: string) => void;
  /** The terminal (herdr pane) gained or lost focus. */
  onFocus?: (focused: boolean) => void;
  /** The prompt editor went from empty to holding text, or back. */
  onPromptText?: (hasText: boolean) => void;
  /** Show a subagent's transcript, or (undefined) the main thread again. */
  onViewThread: (subagent: SubagentInfo | undefined) => void;
  /** The side chat window: its prompt, answers, and Esc. */
  sideChat: SideChatHandlers & {
    onInterrupt: () => void;
    /** The window was closed; stop following the side chat. */
    onClose: () => void;
  };
}

const STATE_LABEL: Record<SessionState, string> = {
  connecting: dim("connecting…"),
  // Rendered with the server URL and countdown in renderStatus.
  waiting: colors.warn("waiting for t3 serve…"),
  ready: colors.user("ready"),
  running: colors.accent("running…"),
  blocked: bold(colors.warn("blocked — waiting for input/approval")),
  error: bold(colors.error("error")),
  disconnected: colors.error("disconnected — reconnecting…"),
};

const DOUBLE_CTRL_C_MS = 1500;
const PASTE_START = "\x1b[200~";
/** Focus reporting (DECSET 1004): the terminal then sends FOCUS_IN / FOCUS_OUT. */
const FOCUS_REPORTING_ON = "\x1b[?1004h";
const FOCUS_REPORTING_OFF = "\x1b[?1004l";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";
const PASTE_END = "\x1b[201~";
const IMAGE_MARKER = /\[Image #(\d+)\]/g;

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1000)}k`;
  if (count >= 1_000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

/** "4:05" / "1:02:05" — a clock that counts down without changing width every minute. */
function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * Plain-TS UI shell: transcript (native scrollback) + prompt + status line.
 * Driven entirely from outside via method calls; no Effect imports here.
 */
export class App {
  private tui: TuiMainScreen;
  private browserTabs: readonly BrowserTab[] = [];
  private statusLine = new Text("");
  private sideStatus = "";
  private readonly sideLine: Component = {
    invalidate: () => {},
    render: (width) => this.sideStatus && !this.side ? [truncateToWidth(this.sideStatus, width)] : [],
  };
  private editor: SkillEditor;
  private completion = new SlashCommandProvider();
  /** What sits above the status line: the prompt editor, or a picker. */
  private input: Component;
  private modelLabel = "";
  /** Project directory and git branch the status line starts with. */
  private location: ProjectLocation | undefined;
  /** Undefined until known; null when the model has no effort setting. */
  private effort: string | null | undefined;
  private state: SessionState = "connecting";
  private lastCtrlC = 0;
  /** The key being handled is Shift+Enter: what it submits goes to `onSubmitAndNext`. */
  private submitThenNext = false;
  private assistant = new Map<string, { md: Markdown; text: string }>();
  private activities = new Map<string, Text>();
  /** `html_render` calls already in the transcript. */
  private htmlRenders = new Set<string>();
  /** Grouped activity key → its folded line. */
  private groups = new Map<string, { line: ActivityGroupLine; text: Text }>();
  /** The group a new same-label call may join; only while it's the newest block. */
  private openGroup: { line: ActivityGroupLine; text: Text } | undefined;
  private lastBlock: Parameters<TuiMainScreen["addChild"]>[0] | undefined;
  private runningSince: number | undefined;
  /** Set while the turn has ended but awaited background work holds the thread. */
  private waitingOn: string | undefined;
  private runningTimer: NodeJS.Timeout | undefined;
  /** While the server was never reached: where we wait and when the next attempt runs. */
  private serverWait: { url: string; retryAt: number; timer: NodeJS.Timeout } | undefined;
  private backgroundWork: string | undefined;
  private goal: GoalInfo | undefined;
  /** A prompt held as a likely command typo; submitting it unchanged sends it. */
  private heldTypo: string | undefined;
  /** The server's predicted next prompt; offered whenever the prompt is blank, until a new turn starts. */
  private promptSuggestion: string | undefined;
  private goalLine = new Text("");
  /** Spinner above the input while a turn runs; replaces the status-line state. */
  private spinner: Loader | undefined;
  /** Latest reasoning above the spinner; mounted only while a turn runs and it has text. */
  private thinking = new ThinkingLine();
  private contextWindow: { used: number; max?: number } | undefined;
  private promptCache: { expiresAt: number; estimated: boolean } | undefined;
  /** Ticks the cache countdown; runs only while the cache is hot. */
  private promptCacheTimer: NodeJS.Timeout | undefined;
  private handlers: AppHandlers;
  private keyActions = new Map<KeyId, string>();
  /** Images attached to the prompt being composed, by marker number. */
  private images = new Map<number, PromptImage>();
  /** Ctrl+S: a prompt set aside; it comes back after the next submitted prompt or command. */
  private stash: { text: string; images: Map<number, PromptImage> } | undefined;
  /** Request waiting on the user; shown in place of the editor once no picker is open. */
  private request: PendingRequest | undefined;
  /** Answered request ids, so the prompt doesn't come back before the server catches up. */
  private answeredRequests = new Set<string>();
  /** Unsupported requests already pointed at in the transcript. */
  private notedRequests = new Set<string>();
  /** Why the last save of a secret card failed, shown when the card comes back. */
  private secretError: { requestId: string; message: string } | undefined;
  /** Subagents below the status line; also knows which one is being viewed. */
  private subagents = new SubagentPanel();
  /** The side chat window floating over the bottom of the screen, while open. */
  private side: { panel: SideChatPanel; overlay: OverlayHandle } | undefined;

  constructor(handlers: AppHandlers, terminal: Terminal = new ProcessTerminal()) {
    this.handlers = handlers;
    applyTerminalCapabilities();
    this.tui = new TuiMainScreen(terminal);
    this.editor = new SkillEditor(this.tui, editorTheme);
    this.editor.onSubmit = (text) => {
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      const command = parseSlashCommand(trimmed);
      // A likely mistyped command is held once; Enter on the same text sends it anyway.
      const typo = command ? undefined : slashCommandTypo(trimmed);
      if (typo && this.heldTypo !== trimmed) {
        this.heldTypo = trimmed;
        this.addNote(`${typo} (Enter again sends it to the model)`);
        return;
      }
      this.heldTypo = undefined;
      // Provider-native subagents can't take messages; the prompt stays for the main thread.
      const viewing = this.subagents.getViewing();
      if (!command && viewing && !viewing.canMessage) {
        this.addNote("this provider subagent can't take messages — Esc returns to the main thread");
        return;
      }
      this.editor.setText("");
      this.editor.addToHistory(trimmed);
      const images = this.takeImages(trimmed);
      this.popStash();
      if (command) handlers.onCommand(command);
      else if (this.submitThenNext && handlers.onSubmitAndNext) handlers.onSubmitAndNext(trimmed, images);
      else handlers.onSubmit(trimmed, images);
    };
    let promptHasText = false;
    this.editor.onChange = (text) => {
      const hasText = text.trim().length > 0;
      if (hasText === promptHasText) return;
      promptHasText = hasText;
      handlers.onPromptText?.(hasText);
    };
    this.editor.setAutocompleteProvider(this.completion);

    this.input = this.editor;
    this.tui.addChild(this.editor);
    this.tui.addChild(this.statusLine);
    this.tui.addChild(this.sideLine);
    this.tui.setFocus(this.editor);
    this.tui.addInputListener((data) => this.onGlobalInput(data));
    this.renderStatus();
  }

  start(): void {
    this.tui.start();
    this.tui.terminal.write(FOCUS_REPORTING_ON);
  }

  /**
   * Register a global key. Checked after the built-in Esc/Ctrl+C/Ctrl+D keys
   * and before the editor sees the input, so bind modifier chords only —
   * printable keys belong to the prompt.
   */
  bindKey(key: KeyId, actionId: string): void {
    this.keyActions.set(key, actionId);
  }

  stop(): void {
    this.clearServerWait();
    if (this.runningTimer) {
      clearInterval(this.runningTimer);
      this.runningTimer = undefined;
    }
    this.stopPromptCacheTimer();
    this.spinner?.stop();
    this.tui.terminal.write(FOCUS_REPORTING_OFF);
    this.tui.stop();
  }

  setTitle(title: string): void {
    this.tui.terminal.setTitle(title);
  }

  setLocation(location: ProjectLocation): void {
    const old = this.location;
    if (
      old &&
      location.project === old.project &&
      location.branch === old.branch &&
      location.dirty === old.dirty
    ) {
      return;
    }
    this.location = location;
    this.renderStatus();
  }

  /** Skills `/` and `$` complete, and whose `$name` mentions the prompt colors. */
  setSkills(skills: readonly CompletableSkill[]): void {
    this.completion.setSkills(skills);
    this.editor.setSkillNames(skills.map((skill) => skill.name));
    this.tui.requestRender();
  }

  /** The provider's predicted next prompt, or undefined once there is none. */
  setPromptSuggestion(text: string | undefined): void {
    this.promptSuggestion = text;
    this.renderSuggestion();
  }

  /** The suggestion Tab would take now, while the prompt goes to the main thread. */
  private offeredSuggestion(): string | undefined {
    const text = this.promptSuggestion;
    if (text === undefined) return undefined;
    if (this.subagents.getViewing() !== undefined) return undefined;
    return text;
  }

  private renderSuggestion(): void {
    this.editor.setGhostText(this.offeredSuggestion());
    this.tui.requestRender();
  }

  /** Tab or → replaces a blank prompt with the suggestion. */
  private suggestionInput(data: string): { consume: true } | undefined {
    const text = this.offeredSuggestion();
    if (text === undefined || this.input !== this.editor) return undefined;
    if (!matchesKey(data, "tab") && !matchesKey(data, "right")) return undefined;
    if (!this.editor.canShowGhostText()) return undefined;
    this.editor.setText(text);
    // Consumed input doesn't trigger a render; without this the text stays dimmed.
    this.tui.requestRender();
    return { consume: true };
  }

  setModelLabel(label: string): void {
    this.modelLabel = label;
    this.renderStatus();
  }

  /** Reasoning effort for the next prompt; null = model has no effort setting. */
  setEffort(effort: string | null): void {
    this.effort = effort;
    this.renderStatus();
  }

  /** The thread's subagents to list below the status line (spawn order). */
  setSubagents(rows: readonly SubagentInfo[]): void {
    this.subagents.setRows(rows);
    // The viewed subagent's model may have come in with these rows.
    this.renderStatus();
    this.mountBottom();
  }

  /** Every subagent of the thread (`/agents`); resolves the chosen one. */
  async pickSubagent(rows: readonly SubagentInfo[]): Promise<SubagentInfo | undefined> {
    const viewing = this.subagents.getViewing()?.threadId;
    const id = await this.pick(
      "View a subagent",
      rows.map((row) => ({
        value: row.threadId,
        label: (row.threadId === viewing ? "● " : "  ") + row.title,
        description: [
          row.status,
          row.startedAt === undefined ? undefined : formatElapsed((row.completedAt ?? Date.now()) - row.startedAt),
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    );
    return rows.find((row) => row.threadId === id);
  }

  /**
   * Open the side chat window (or keep the open one), with `question` as its
   * first prompt when starting a new side chat. Keys go to the window until
   * it closes.
   */
  openSideChat(question?: string): void {
    if (question !== undefined) this.dismissSideChat();
    if (!this.side) {
      const panel = new SideChatPanel(this.tui, this.handlers.sideChat);
      const overlay = this.tui.showOverlay(panel, { anchor: "bottom-center", width: "100%" });
      this.side = { panel, overlay };
      this.updateMainNotice();
    }
    if (question !== undefined) this.side.panel.addUserMessage(question);
  }

  setSideStatus(last: Pick<ThreadCandidate, "state" | "title" | "model"> | undefined, running: number, blocked: number): void {
    this.sideStatus = formatSideStatus(last, running, blocked);
    this.tui.requestRender();
  }

  sideChatEvent(event: SideChatEvent): void {
    this.side?.panel.apply(event);
  }

  /** Close the window and tell the session to stop following the side chat. */
  closeSideChat(): void {
    if (!this.side) return;
    this.dismissSideChat();
    this.handlers.sideChat.onClose();
  }

  /** Take the window down; the main prompt (or request) gets the keys back. */
  private dismissSideChat(): void {
    const side = this.side;
    if (!side) return;
    this.side = undefined;
    side.panel.dispose();
    side.overlay.hide();
    this.tui.setFocus(this.input);
    this.tui.requestRender();
  }

  /** Tell the side chat window when the main thread waits on the user. */
  private updateMainNotice(): void {
    const waiting = this.request !== undefined && this.request.kind !== "unsupported";
    this.side?.panel.setMainNotice(
      waiting ? "⏺ the main thread is waiting for you — close the side chat to answer" : undefined,
    );
  }

  /** Work the thread left running ("1 subagent, 2 shells"); undefined hides it. */
  /** The thread's `/goal`, shown above the prompt; `supported` offers `/goal` in completion. */
  setGoal(goal: GoalInfo | undefined, supported: boolean): void {
    this.completion.setGoalSupported(supported);
    const shown = this.goal !== undefined;
    this.goal = goal;
    if (shown !== (goal !== undefined)) this.mountBottom();
    this.renderStatus();
  }

  setBackgroundWork(summary: string | undefined): void {
    this.backgroundWork = summary;
    this.renderStatus();
  }

  setBrowserTabs(tabs: typeof this.browserTabs): void {
    const changed = tabs.length !== this.browserTabs.length;
    this.browserTabs = tabs;
    if (changed) this.renderStatus();
  }

  async pickBrowserTab() {
    const tabs = this.browserTabs;
    if (!tabs.length) {
      this.addNote("no server browser tabs in this thread");
      return;
    }
    if (tabs.length === 1) return tabs[0];
    const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
    const id = await this.pick("Attach to browser", tabs.map(({ tabId, title, url }) => ({
      value: tabId,
      label: clean(title) || clean(url) || "New tab",
      description: title ? clean(url) : "",
    })));
    return this.browserTabs.find((tab) => tab.tabId === id);
  }

  setContextWindow(usedTokens: number, maxTokens?: number): void {
    this.contextWindow = maxTokens === undefined ? { used: usedTokens } : { used: usedTokens, max: maxTokens };
    this.renderStatus();
  }

  /** Epoch ms the prompt cache goes cold; undefined hides it. */
  setPromptCache(expiresAt: number | undefined, estimated: boolean): void {
    this.promptCache = expiresAt === undefined ? undefined : { expiresAt, estimated };
    this.renderStatus();
  }

  /** Show that `url` is unreachable and the next attempt runs at `retryAt` (epoch ms). */
  waitForServer(url: string, retryAt: number): void {
    this.setState("waiting");
    const timer = this.serverWait?.timer ?? setInterval(() => this.renderStatus(), 1000);
    this.serverWait = { url, retryAt, timer };
    this.renderStatus();
  }

  private clearServerWait(): void {
    if (!this.serverWait) return;
    clearInterval(this.serverWait.timer);
    this.serverWait = undefined;
  }

  setState(state: SessionState, runningSince?: string, waitingOn?: string): void {
    this.state = state;
    if (state !== "waiting") this.clearServerWait();
    if (state === "running") {
      const parsed = runningSince ? Date.parse(runningSince) : NaN;
      // The turn-vs-wait clocks measure different things; never carry one into the other.
      const phaseChanged = (waitingOn === undefined) !== (this.waitingOn === undefined);
      this.waitingOn = waitingOn;
      // Keep an earlier local start if the server hasn't stamped the turn yet.
      this.runningSince = Number.isFinite(parsed)
        ? parsed
        : phaseChanged
          ? Date.now()
          : (this.runningSince ?? Date.now());
      // The turn ended: its reasoning is no longer live.
      if (waitingOn !== undefined) this.clearThinking();
      this.runningTimer ??= setInterval(() => this.renderStatus(), 1000);
      if (!this.spinner) {
        this.spinner = new Loader(this.tui, colors.accent, (s) => s, "");
        this.mountBottom();
      }
    } else {
      this.runningSince = undefined;
      this.waitingOn = undefined;
      if (this.runningTimer) {
        clearInterval(this.runningTimer);
        this.runningTimer = undefined;
      }
      if (this.spinner) {
        this.spinner.stop();
        this.tui.removeChild(this.spinner);
        this.spinner = undefined;
      }
      this.clearThinking();
    }
    this.renderStatus();
  }

  /**
   * Live reasoning for item `key` (full text so far). Shown only while a turn
   * runs and dropped when it ends, so thinking never lands in scrollback.
   */
  setThinking(key: string, text: string): void {
    if ((this.state !== "running" || this.waitingOn !== undefined) && this.state !== "blocked") return;
    const wasEmpty = this.thinking.isEmpty();
    if (!this.thinking.update(key, text)) return;
    if (wasEmpty) this.mountBottom();
    else this.tui.requestRender();
  }

  private clearThinking(): void {
    if (this.thinking.isEmpty()) return;
    this.tui.removeChild(this.thinking);
    this.thinking = new ThinkingLine();
    this.tui.requestRender();
  }

  getState(): SessionState {
    return this.state;
  }

  addUserMessage(text: string): void {
    this.addBlock(new Text(bold("❯ ") + text, 0, 1, colors.promptBackground));
  }

  /**
   * Add or update-in-place the activity line identified by `key`. `body` lines
   * render indented below it; leading +/- gets diff coloring. Lines with a
   * `group` fold into the previous block when it is a group of the same label.
   */
  upsertActivity(
    key: string,
    line: string,
    tone: "tool" | "approval" | "error" = "tool",
    body?: readonly string[],
    group?: ActivityGroup,
  ): void {
    if (group && !this.activities.has(key)) {
      this.upsertGroupedActivity(key, group);
      return;
    }
    const rendered = formatActivity(line, tone, body);
    const existing = this.activities.get(key);
    if (existing) {
      existing.setText(rendered);
      this.tui.requestRender();
      return;
    }
    const text = new Text(rendered);
    this.activities.set(key, text);
    this.addBlock(text);
  }

  /** A page the agent showed, as a still image in the transcript. */
  addHtmlRender(key: string, render: HtmlRender): void {
    if (this.htmlRenders.has(key)) return;
    this.htmlRenders.add(key);
    const { columns, rows } = this.tui.terminal;
    this.addBlock(new HtmlRenderBlock(render, columns, rows, () => this.tui.requestRender()));
  }

  private upsertGroupedActivity(key: string, group: ActivityGroup): void {
    let entry = this.groups.get(key);
    let created = false;
    if (!entry) {
      const open = this.openGroup;
      if (open && open.text === this.lastBlock && open.line.label === group.label) {
        entry = open;
      } else {
        entry = { line: new ActivityGroupLine(group.label), text: new Text("") };
        created = true;
      }
      this.groups.set(key, entry);
    }
    entry.line.upsert(key, group);
    entry.text.setText(colors.activity(`⏺ ${entry.line.render()}`));
    if (created) {
      this.openGroup = entry;
      this.addBlock(entry.text);
    } else {
      this.tui.requestRender();
    }
  }

  /**
   * Show the resume picker in place of the prompt until a thread is chosen.
   * Resolves undefined on cancel, with the prompt back in place.
   */
  pickThread(candidates: readonly ThreadCandidate[]): Promise<string | undefined> {
    return this.pick("Resume a thread", threadItems(candidates));
  }

  /** `/side-resume` picker over the thread's side chats; resolves the chosen id. */
  pickSideChat(candidates: readonly ThreadCandidate[]): Promise<string | undefined> {
    return this.pick("Reopen a side chat", threadItems(candidates));
  }

  /** `/model` (or `/default-model`) picker over the favorites; resolves undefined on cancel. */
  async pickModel(
    candidates: readonly ModelCandidate[],
    title = "Switch model",
  ): Promise<ModelCandidate | undefined> {
    const items = modelItems(candidates);
    const current = candidates.findIndex((candidate) => candidate.current);
    const index = await this.pick(title, items, items[current]?.value);
    return index === undefined ? undefined : candidates[Number(index)];
  }

  /** The pending request (or none); takes over the input until answered. */
  setPendingRequest(request: PendingRequest | undefined): void {
    this.request = request && !this.answeredRequests.has(request.requestId) ? request : undefined;
    if (!request) this.answeredRequests.clear();
    if (request?.kind === "unsupported" && !this.notedRequests.has(request.requestId)) {
      this.notedRequests.add(request.requestId);
      const detail = request.detail ? dim(` · ${request.detail}`) : "";
      this.addBlock(new Text(`${colors.warn(`⏺ ${request.title}`)} — answer it in the T3 Code app${detail}`, 0, 0));
    }
    this.showRequest();
    this.updateMainNotice();
  }

  /** A secret answer did not go through: say why and show the card again. */
  secretFailed(requestId: string, message: string): void {
    this.answeredRequests.delete(requestId);
    this.secretError = { requestId, message };
    this.showRequest();
  }

  private requestPromptShown(): ApprovalPrompt | SecretPrompt | QuestionPrompt | undefined {
    const input = this.input;
    return input instanceof ApprovalPrompt || input instanceof SecretPrompt || input instanceof QuestionPrompt
      ? input
      : undefined;
  }

  /** Show the pending request, or drop a stale one; never over an open picker. */
  private showRequest(): void {
    const shown = this.requestPromptShown();
    const request = this.request?.kind === "unsupported" ? undefined : this.request;
    if (shown && request && shown.request.requestId === request.requestId && shown.request.kind === request.kind) return;
    if (!request) {
      if (shown) this.swapInput(this.editor);
      return;
    }
    if (!shown && this.input !== this.editor) return;
    /** Take the prompt down and echo the answer; secret values never get here. */
    const answered = (echo: string, declined: boolean) => {
      this.answeredRequests.add(request.requestId);
      this.request = undefined;
      this.addBlock(new Text((declined ? colors.error : colors.user)(`  ⎿ ${echo}`), 0, 0));
      this.swapInput(this.editor);
    };
    switch (request.kind) {
      case "approval":
        this.swapInput(
          new ApprovalPrompt(request, (decision) => {
            const label = request.options.find((option) => option.decision === decision)?.label ?? decision;
            answered(label, decision === "decline" || decision === "cancel");
            this.handlers.onApprovalDecision(request.requestId, decision);
          }),
        );
        return;
      case "secret": {
        const error = this.secretError?.requestId === request.requestId ? this.secretError.message : undefined;
        this.secretError = undefined;
        this.swapInput(
          new SecretPrompt(
            request,
            (answer) => {
              answered(answer.type === "save" ? `${request.title}: saved` : `${request.title}: declined`, answer.type !== "save");
              this.handlers.onSecretAnswer(request.requestId, answer);
            },
            error,
          ),
        );
        return;
      }
      case "question":
        this.swapInput(
          new QuestionPrompt(
            request,
            (answers) => {
              const echo = request.questions
                .map((question) => {
                  const answer = answers[question.id];
                  return typeof answer === "string" ? answer : (answer ?? []).join(", ");
                })
                .join(" · ");
              answered(echo, false);
              this.handlers.onQuestionAnswer(request.requestId, answers);
            },
            () => {
              answered("Dismissed", true);
              this.handlers.onQuestionDismiss(request.requestId);
            },
          ),
        );
        return;
    }
  }

  /** `/permission` picker, the current mode marked; resolves undefined on cancel. */
  async pickPermission(current: PermissionMode | undefined): Promise<PermissionMode | undefined> {
    const value = await this.pick(
      "Permission mode",
      PERMISSION_OPTIONS.map((option) => ({
        value: option.mode,
        label: (option.mode === current ? "● " : "  ") + option.label,
        description: option.description,
      })),
      current,
    );
    return PERMISSION_OPTIONS.find((option) => option.mode === value)?.mode;
  }

  /** `/effort` picker over the model's choices, the current one preselected; resolves undefined on cancel. */
  pickEffort(effort: EffortState): Promise<string | undefined> {
    return this.pick(
      "Reasoning effort",
      effort.choices.map((id, i) => ({
        value: id,
        label: (id === effort.value ? "● " : "  ") + (effort.choiceLabels[i] ?? id),
      })),
      effort.value,
    );
  }

  /** `/snooze` picker over upstream's default presets; resolves undefined on cancel. */
  async pickSnooze(): Promise<Date | undefined> {
    const now = new Date();
    const options: SnoozeOption[] = snoozePresets(now);
    const index = await this.pick(
      "Snooze until",
      options.map((option, i) => ({ value: String(i), label: option.label, description: formatWake(option.wake, now) })),
    );
    return index === undefined ? undefined : options[Number(index)]?.wake;
  }

  /**
   * Copy text to the clipboard: OSC 52 asks the terminal (works over SSH and
   * through herdr), and a local wl-copy/xclip covers terminals that ignore it.
   */
  async copyToClipboard(text: string): Promise<void> {
    this.tui.terminal.write(osc52(text));
    await copyWithClipboardTool(text);
  }

  /** Show a picker in place of the prompt; the prompt comes back either way. */
  private pick(header: string, items: readonly SelectItem[], initialValue?: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      const done = (value: string | undefined) => {
        this.swapInput(this.editor);
        resolve(value);
        // A request that arrived while the picker was open takes over now.
        this.showRequest();
      };
      this.swapInput(new Picker(header, items, done, () => done(undefined), initialValue));
    });
  }

  /**
   * Drop the whole transcript before showing another thread. The forced full
   * render clears the screen and scrollback, so the old thread doesn't linger.
   * `viewing` is the subagent shown next; undefined = a main thread.
   */
  resetTranscript(viewing?: SubagentInfo): void {
    // Another thread: its side chat is not this one's.
    this.dismissSideChat();
    this.subagents.blur();
    this.subagents.setViewing(viewing);
    this.tui.clear();
    this.assistant.clear();
    this.activities.clear();
    this.htmlRenders.clear();
    this.groups.clear();
    this.openGroup = undefined;
    this.lastBlock = undefined;
    this.thinking = new ThinkingLine();
    this.contextWindow = undefined;
    this.promptCache = undefined;
    this.mountBottom();
    this.focusInput();
    this.renderStatus();
    if (viewing) {
      this.addNote(
        viewing.canMessage
          ? `subagent · ${viewing.title} — prompts go to this subagent, Esc returns to the main thread`
          : `provider subagent · ${viewing.title} — read-only, Esc returns to the main thread`,
      );
    }
    this.tui.requestRender(true);
  }

  /** Live session rows for `/status`: model, effort, state, context. */
  statusRows(): [string, string][] {
    const rows: [string, string][] = [];
    // Model, context and cache rows follow the shown thread, like the status line.
    const viewing = this.subagents.getViewing();
    if (viewing) {
      rows.push(["subagent", viewing.title]);
      rows.push(["model", viewing.model ?? "unknown"]);
      if (viewing.effort) rows.push(["effort", viewing.effort]);
    } else {
      if (this.modelLabel) rows.push(["model", this.modelLabel]);
      if (this.effort !== undefined) rows.push(["effort", this.effort ?? "n/a"]);
    }
    const elapsed =
      this.state === "running" && this.runningSince !== undefined
        ? " " + dim(formatElapsed(Date.now() - this.runningSince))
        : "";
    rows.push(["state", (this.waitingOn ?? STATE_LABEL[this.state]) + elapsed]);
    if (this.backgroundWork) rows.push(["background", this.backgroundWork]);
    if (this.contextWindow) {
      const { used, max } = this.contextWindow;
      rows.push([
        "context",
        max
          ? `${formatTokens(used)} / ${formatTokens(max)} tokens (${Math.round((used / max) * 100)}%)`
          : `${formatTokens(used)} tokens`,
      ]);
    }
    if (this.promptCache) {
      const { expiresAt, estimated } = this.promptCache;
      const left = expiresAt - Date.now();
      const note = estimated ? dim(" (estimated)") : "";
      rows.push([
        "prompt cache",
        (left > 0
          ? `hot, ${formatElapsed(left)} left`
          : `cold for ${formatElapsed(-left)}`) + note,
      ]);
    }
    return rows;
  }

  /** Start screen: a one-time box at the top of the transcript. */
  showWelcome(info: WelcomeInfo): void {
    this.addBlock(new Welcome(info));
  }

  addNote(text: string): void {
    this.addBlock(new Text(dim(text), 0, 1));
  }

  addErrorNote(text: string): void {
    this.addBlock(new Text(colors.error(text), 0, 1));
  }

  /** Streaming assistant output: deltas append, non-streaming replaces. */
  assistantMessage(messageId: string, content: string, streaming: boolean): void {
    // The reply now says what's going on; stale reasoning would only distract.
    this.clearThinking();
    let entry = this.assistant.get(messageId);
    if (!entry) {
      entry = { md: new Markdown("", 0, 1, markdownTheme), text: "" };
      this.assistant.set(messageId, entry);
      this.addBlock(entry.md);
    }
    entry.text = streaming ? entry.text + content : content;
    entry.md.setText(entry.text);
    this.tui.requestRender();
  }

  private addBlock(component: Parameters<TuiMainScreen["addChild"]>[0]): void {
    // Keep order: transcript blocks precede the spinner, input (editor/picker) + status line.
    this.unmountBottom();
    this.tui.addChild(component);
    this.lastBlock = component;
    this.mountBottom();
  }

  private swapInput(next: Component): void {
    // A picker or approval takes the keys; the list must not keep them.
    this.subagents.blur();
    this.unmountBottom();
    this.input = next;
    this.mountBottom();
    this.focusInput();
  }

  /** Give the keys to the input, unless the side chat window holds them. */
  private focusInput(): void {
    if (!this.side) this.tui.setFocus(this.input);
  }

  private unmountBottom(): void {
    this.tui.removeChild(this.thinking);
    if (this.spinner) this.tui.removeChild(this.spinner);
    this.tui.removeChild(this.goalLine);
    this.tui.removeChild(this.input);
    this.tui.removeChild(this.statusLine);
    this.tui.removeChild(this.sideLine);
    this.tui.removeChild(this.subagents);
  }

  /** (Re)append the bottom stack: thinking + spinner (while running), input, status line. */
  private mountBottom(): void {
    this.unmountBottom();
    if (!this.thinking.isEmpty()) this.tui.addChild(this.thinking);
    if (this.spinner) this.tui.addChild(this.spinner);
    if (this.goal) this.tui.addChild(this.goalLine);
    this.tui.addChild(this.input);
    this.tui.addChild(this.statusLine);
    this.tui.addChild(this.sideLine);
    if (this.subagents.isVisible()) this.tui.addChild(this.subagents);
    this.tui.requestRender();
  }

  private renderStatus(): void {
    const parts: string[] = [];
    if (this.location) {
      // Yellow while there are uncommitted changes.
      const iconColor = this.location.dirty ? colors.warn : colors.accent;
      const icon = this.location.branch ? iconColor("⎇ ") : "";
      parts.push(icon + dim(formatLocation(this.location)));
    }
    // "Provider / model: effort"; models without an effort setting show no suffix.
    // Viewing a subagent shows its model, never the main thread's, so the two aren't confused.
    const viewing = this.subagents.getViewing();
    if (viewing) {
      const effort = viewing.effort ? dim(": ") + colors.accent(viewing.effort) : "";
      parts.push(colors.accent("subagent ") + dim(viewing.model ?? "model unknown") + effort);
    } else {
      const effort = this.effort ? dim(": ") + colors.accent(this.effort) : "";
      if (this.modelLabel) parts.push(dim(this.modelLabel) + effort);
    }
    // While running, the spinner above the input carries the state.
    if (this.spinner) {
      const elapsed = this.runningSince !== undefined ? formatElapsed(Date.now() - this.runningSince) : undefined;
      // Waiting: the turn is over, so there's nothing to interrupt; the agent wakes when the work ends.
      this.spinner.setMessage(
        this.waitingOn !== undefined
          ? colors.accent(this.waitingOn) + (elapsed ? " " + dim(`(${elapsed})`) : "")
          : colors.accent("Working…") +
              " " +
              dim(
                `(${elapsed ? elapsed + " · " : ""}${this.subagents.getViewing() === undefined ? "esc to interrupt" : "main thread"})`,
              ),
      );
    } else if (this.state === "waiting" && this.serverWait) {
      const seconds = Math.max(0, Math.ceil((this.serverWait.retryAt - Date.now()) / 1000));
      parts.push(
        colors.warn(`waiting for t3 serve at ${this.serverWait.url}…`) +
          " " +
          dim(seconds > 0 ? `(retry in ${seconds}s)` : "(retrying)"),
      );
    } else if (this.state !== "ready") {
      parts.push(STATE_LABEL[this.state]);
    }
    if (this.browserTabs.length) parts.push(colors.accent(`/browser ${this.browserTabs.length}`));
    if (this.backgroundWork) parts.push(colors.accent("⚙ ") + dim(this.backgroundWork));
    if (this.stash) parts.push(colors.warn("stashed prompt"));
    if (this.contextWindow) {
      const { used, max } = this.contextWindow;
      const pct = max ? Math.round((used / max) * 100) : undefined;
      const text = max
        ? `${formatTokens(used)}/${formatTokens(max)} ${pct}%`
        : `${formatTokens(used)} tokens`;
      const color = pct !== undefined && pct >= 80 ? colors.warn : dim;
      parts.push(color(text));
    }
    // A running turn keeps the cache warm; the countdown restarts when it reports usage.
    // Waiting on background work is idle time, so the cache cools and the countdown shows.
    const cacheLeft = this.promptCache ? this.promptCache.expiresAt - Date.now() : undefined;
    if (cacheLeft !== undefined && (!this.spinner || this.waitingOn !== undefined)) {
      const prefix = this.promptCache!.estimated ? "cache ~" : "cache ";
      parts.push(
        cacheLeft <= 0
          ? dim("cache ") + colors.error("Cold")
          : (cacheLeft < 60_000 ? colors.warn : dim)(prefix + formatCountdown(cacheLeft)),
      );
    }
    if (cacheLeft !== undefined && cacheLeft > 0) {
      this.promptCacheTimer ??= setInterval(() => this.renderStatus(), 1000);
    } else {
      this.stopPromptCacheTimer();
    }
    this.statusLine.setText(parts.join(dim("  ·  ")));
    this.goalLine.setText(this.goal ? formatGoalLine(this.goal, this.spinner !== undefined) : "");
    this.tui.requestRender();
  }

  private attachImage(image: PromptImage): void {
    const n = Math.max(0, ...this.images.keys()) + 1;
    this.images.set(n, image);
    this.editor.insertTextAtCursor(`[Image #${n}] `);
    this.tui.requestRender();
  }

  /** Images still referenced by `text`; clears the attachment list. */
  private takeImages(text: string): PromptImage[] {
    const used = new Set<number>();
    for (const match of text.matchAll(IMAGE_MARKER)) used.add(Number(match[1]));
    const images = [...used].flatMap((n) => this.images.get(n) ?? []);
    this.images.clear();
    return images;
  }

  /**
   * Ctrl+S: set the prompt aside (with its images) to run a command or another
   * prompt first. With a stash already held, the two swap; on an empty prompt
   * the stash comes straight back.
   */
  private toggleStash(): void {
    const text = this.editor.getText();
    const previous = this.stash;
    if (text.trim().length === 0) {
      if (!previous) return;
      this.popStash();
    } else {
      const used = new Set([...text.matchAll(IMAGE_MARKER)].map((match) => Number(match[1])));
      const images = new Map([...this.images].filter(([n]) => used.has(n)));
      this.stash = { text, images };
      this.editor.setText(previous?.text ?? "");
      this.images = previous?.images ?? new Map();
    }
    this.renderStatus();
  }

  /** Put the stashed prompt back into the (just cleared) editor. */
  private popStash(): void {
    const stash = this.stash;
    if (!stash) return;
    this.stash = undefined;
    this.editor.setText(stash.text);
    this.images = stash.images;
    this.renderStatus();
  }

  private pasteImageFile(file: string, text: string): void {
    loadImageFile(file).then(
      (image) => this.attachImage(image),
      (error: unknown) => {
        this.addNote(`not attached: ${error instanceof Error ? error.message : String(error)}`);
        this.editor.insertTextAtCursor(text);
        this.tui.requestRender();
      },
    );
  }

  private pasteClipboard({ imageOnly = false } = {}): void {
    readClipboard({ imageOnly }).then(
      (content) => {
        if (!content || this.input !== this.editor || this.side) return;
        if (typeof content !== "string") {
          this.attachImage(content);
          return;
        }
        const file = imagePathFromPaste(content);
        if (file) return this.pasteImageFile(file, content);
        // An embedded paste terminator must never turn clipboard text into keystrokes.
        const text = content.replaceAll("\x1b", "");
        this.editor.handleInput(PASTE_START + text + PASTE_END);
        this.tui.requestRender();
      },
      (error: unknown) => this.addNote(error instanceof Error ? error.message : String(error)),
    );
  }

  private stopPromptCacheTimer(): void {
    if (this.promptCacheTimer) {
      clearInterval(this.promptCacheTimer);
      this.promptCacheTimer = undefined;
    }
  }

  /**
   * Subagent navigation: ↓ on an empty prompt focuses the list; there ↑/↓
   * move, Enter views, Esc (or typing) goes back to the prompt. Esc while
   * viewing a subagent returns to the main thread (never interrupts it).
   */
  private subagentInput(data: string): { consume: true } | undefined {
    const panel = this.subagents;
    if (panel.isFocused()) {
      if (matchesKey(data, "up") || matchesKey(data, "down")) {
        panel.move(matchesKey(data, "up") ? -1 : 1);
      } else if (matchesKey(data, "enter") || matchesKey(data, "return")) {
        const target = panel.selected();
        panel.blur();
        if (target && target.row?.threadId !== panel.getViewing()?.threadId) this.handlers.onViewThread(target.row);
      } else if (matchesKey(data, "escape")) {
        panel.blur();
      } else {
        // Typing goes to the prompt.
        panel.blur();
        this.tui.requestRender();
        return undefined;
      }
      this.tui.requestRender();
      return { consume: true };
    }
    if (this.input !== this.editor) return undefined;
    if (matchesKey(data, "down") && this.editor.getText().length === 0 && panel.focus()) {
      this.tui.requestRender();
      return { consume: true };
    }
    if (matchesKey(data, "escape") && panel.getViewing() !== undefined) {
      this.handlers.onViewThread(undefined);
      return { consume: true };
    }
    return undefined;
  }

  /**
   * Esc detaches without interrupting. Requests keep their own Esc bindings.
   * Ctrl+C clears a draft first, then interrupts a running turn.
   */
  private sideChatInput(panel: SideChatPanel, data: string): { consume: true } | undefined {
    const action = panel.windowAction(data);
    if (action) {
      if (action === "close") this.closeSideChat();
      else if (action === "interrupt") this.handlers.sideChat.onInterrupt();
      else {
        panel.editor.setText("");
        this.tui.requestRender();
      }
      return { consume: true };
    }
    if (matchesKey(data, "escape")) return undefined;
    for (const [key, actionId] of this.keyActions) {
      if (matchesKey(data, key)) {
        this.handlers.onKeyAction?.(actionId);
        return { consume: true };
      }
    }
    return undefined;
  }

  private onGlobalInput(data: string): { consume?: boolean; data?: string } | undefined {
    if (data === FOCUS_IN || data === FOCUS_OUT) {
      this.handlers.onFocus?.(data === FOCUS_IN);
      return { consume: true };
    }
    // Kitty protocol delivers release/repeat events too; only act on presses.
    if (isKeyRelease(data)) return undefined;
    this.submitThenNext = false;
    if (this.side) return this.sideChatInput(this.side.panel, data);
    if (this.handlers.onSubmitAndNext && this.input === this.editor && matchesKey(data, "shift+enter")) {
      // The editor handles it as Enter, open completions included.
      this.submitThenNext = true;
      data = "\r";
      return this.subagentInput(data) ?? { data };
    }
    // Pasted image paths (herdr --remote's clipboard bridge, file drops) become attachments.
    if (this.input === this.editor && data.startsWith(PASTE_START) && data.endsWith(PASTE_END)) {
      const text = data.slice(PASTE_START.length, -PASTE_END.length);
      // The terminal's own paste (Ctrl+Shift+V) sends an empty paste when the
      // clipboard holds only an image; fetch that image ourselves.
      if (text.length === 0) {
        this.pasteClipboard({ imageOnly: true });
        return { consume: true };
      }
      const file = imagePathFromPaste(text);
      if (file) {
        this.pasteImageFile(file, text);
        return { consume: true };
      }
    }
    if ((matchesKey(data, "ctrl+v") || matchesKey(data, "ctrl+shift+v")) && this.input === this.editor) {
      this.pasteClipboard();
      return { consume: true };
    }
    const subagentKey = this.subagentInput(data);
    if (subagentKey) return subagentKey;
    const suggestionKey = this.suggestionInput(data);
    if (suggestionKey) return suggestionKey;
    // Over a picker or request prompt, Esc belongs to it (e.g. declines a secret mid-run).
    if (
      matchesKey(data, "escape") &&
      this.input === this.editor &&
      this.state === "running" &&
      this.waitingOn === undefined
    ) {
      this.handlers.onInterrupt();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+s") && this.input === this.editor) {
      this.toggleStash();
      return { consume: true };
    }
    // Ctrl+D on an empty prompt = EOF-style quit, like shells.
    if (matchesKey(data, "ctrl+d") && this.editor.getText().length === 0) {
      this.handlers.onQuit();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+c")) {
      const now = Date.now();
      if (this.editor.getText().length > 0) {
        this.editor.setText("");
        this.images.clear();
        // Consumed input doesn't trigger a render; without this the text stays visible.
        this.tui.requestRender();
        this.lastCtrlC = now;
        return { consume: true };
      }
      if (now - this.lastCtrlC < DOUBLE_CTRL_C_MS) {
        this.handlers.onQuit();
      } else {
        this.lastCtrlC = now;
        this.addNote("press Ctrl+C again to quit (agent keeps running server-side)");
      }
      return { consume: true };
    }
    for (const [key, actionId] of this.keyActions) {
      if (matchesKey(data, key)) {
        this.handlers.onKeyAction?.(actionId);
        return { consume: true };
      }
    }
    if (this.input === this.editor && matchesKey(data, "alt+p")) {
      this.handlers.onCommand({ name: "browser" });
      return { consume: true };
    }
    return undefined;
  }
}
