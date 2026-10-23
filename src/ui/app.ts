import {
  Editor,
  isKeyRelease,
  type KeyId,
  Markdown,
  matchesKey,
  ProcessTerminal,
  Text,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { bold, colors, dim, editorTheme, markdownTheme } from "./theme.js";

export type SessionState =
  | "connecting"
  | "ready"
  | "running"
  | "blocked"
  | "error"
  | "disconnected";

export interface AppHandlers {
  onSubmit: (text: string) => void;
  onInterrupt: () => void;
  onQuit: () => void;
  /** Fired for a key registered via `bindKey`; the id is caller-defined. */
  onKeyAction?: (id: string) => void;
}

const STATE_LABEL: Record<SessionState, string> = {
  connecting: dim("connecting…"),
  ready: colors.user("ready"),
  running: colors.accent("running…"),
  blocked: bold(colors.warn("blocked — waiting for input/approval")),
  error: bold(colors.error("error")),
  disconnected: colors.error("disconnected — reconnecting…"),
};

const DOUBLE_CTRL_C_MS = 1500;

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1000)}k`;
  if (count >= 1_000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function colorDiffLine(line: string): string {
  if (line.startsWith("+")) return colors.diffAdd(line);
  if (line.startsWith("-")) return colors.diffDel(line);
  return dim(line);
}

/**
 * Plain-TS UI shell: transcript (native scrollback) + status line + prompt.
 * Driven entirely from outside via method calls; no Effect imports here.
 */
export class App {
  private tui: TuiMainScreen;
  private statusLine = new Text("");
  private editor: Editor;
  private modelLabel = "";
  private state: SessionState = "connecting";
  private lastCtrlC = 0;
  private assistant = new Map<string, { md: Markdown; text: string }>();
  private activities = new Map<string, Text>();
  private runningSince: number | undefined;
  private runningTimer: NodeJS.Timeout | undefined;
  private contextWindow: { used: number; max?: number } | undefined;
  private handlers: AppHandlers;
  private keyActions = new Map<KeyId, string>();

  constructor(handlers: AppHandlers) {
    this.handlers = handlers;
    this.tui = new TuiMainScreen(new ProcessTerminal());
    this.editor = new Editor(this.tui, editorTheme);
    this.editor.onSubmit = (text) => {
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      this.editor.setText("");
      this.editor.addToHistory(trimmed);
      handlers.onSubmit(trimmed);
    };

    this.tui.addChild(this.statusLine);
    this.tui.addChild(this.editor);
    this.tui.setFocus(this.editor);
    this.tui.addInputListener((data) => this.onGlobalInput(data));
    this.renderStatus();
  }

  start(): void {
    this.tui.start();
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
    if (this.runningTimer) {
      clearInterval(this.runningTimer);
      this.runningTimer = undefined;
    }
    this.tui.stop();
  }

  setTitle(title: string): void {
    this.tui.terminal.setTitle(title);
  }

  setModelLabel(label: string): void {
    this.modelLabel = label;
    this.renderStatus();
  }

  setContextWindow(usedTokens: number, maxTokens?: number): void {
    this.contextWindow = maxTokens === undefined ? { used: usedTokens } : { used: usedTokens, max: maxTokens };
    this.renderStatus();
  }

  setState(state: SessionState, runningSince?: string): void {
    this.state = state;
    if (state === "running") {
      const parsed = runningSince ? Date.parse(runningSince) : NaN;
      // Keep an earlier local start if the server hasn't stamped the turn yet.
      this.runningSince = Number.isFinite(parsed) ? parsed : (this.runningSince ?? Date.now());
      this.runningTimer ??= setInterval(() => this.renderStatus(), 1000);
    } else {
      this.runningSince = undefined;
      if (this.runningTimer) {
        clearInterval(this.runningTimer);
        this.runningTimer = undefined;
      }
    }
    this.renderStatus();
  }

  getState(): SessionState {
    return this.state;
  }

  addUserMessage(text: string): void {
    this.addBlock(new Text(colors.user("❯ ") + text, 0, 1));
  }

  /**
   * Add or update-in-place the activity line identified by `key`. `body` lines
   * render indented below it; leading +/- gets diff coloring.
   */
  upsertActivity(
    key: string,
    line: string,
    tone: "tool" | "approval" | "error" = "tool",
    body?: readonly string[],
  ): void {
    const color =
      tone === "error" ? colors.error : tone === "approval" ? colors.warn : colors.activity;
    let rendered = color(`⏺ ${line}`);
    if (body && body.length > 0) {
      rendered += "\n" + body.map((raw) => `  ${colorDiffLine(raw)}`).join("\n");
    }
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

  addNote(text: string): void {
    this.addBlock(new Text(dim(text), 0, 1));
  }

  addErrorNote(text: string): void {
    this.addBlock(new Text(colors.error(text), 0, 1));
  }

  /** Streaming assistant output: deltas append, non-streaming replaces. */
  assistantMessage(messageId: string, content: string, streaming: boolean): void {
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
    // Keep order: transcript blocks precede status line + editor.
    this.tui.removeChild(this.statusLine);
    this.tui.removeChild(this.editor);
    this.tui.addChild(component);
    this.tui.addChild(this.statusLine);
    this.tui.addChild(this.editor);
    this.tui.requestRender();
  }

  private renderStatus(): void {
    const model = this.modelLabel ? dim(this.modelLabel) + dim("  ·  ") : "";
    const timer =
      this.state === "running" && this.runningSince !== undefined
        ? " " + dim(formatElapsed(Date.now() - this.runningSince))
        : "";
    let context = "";
    if (this.contextWindow) {
      const { used, max } = this.contextWindow;
      const pct = max ? Math.round((used / max) * 100) : undefined;
      const text = max
        ? `${formatTokens(used)}/${formatTokens(max)} ${pct}%`
        : `${formatTokens(used)} tokens`;
      const color = pct !== undefined && pct >= 80 ? colors.warn : dim;
      context = dim("  ·  ") + color(text);
    }
    this.statusLine.setText(`${model}${STATE_LABEL[this.state]}${timer}${context}`);
    this.tui.requestRender();
  }

  private onGlobalInput(data: string): { consume?: boolean } | undefined {
    // Kitty protocol delivers release/repeat events too; only act on presses.
    if (isKeyRelease(data)) return undefined;
    if (matchesKey(data, "escape") && this.state === "running") {
      this.handlers.onInterrupt();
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
    return undefined;
  }
}
