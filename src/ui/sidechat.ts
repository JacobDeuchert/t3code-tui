import {
  type Component,
  Editor,
  type Focusable,
  isFocusable,
  Markdown,
  matchesKey,
  Text,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type {
  ApprovalDecision,
  PendingRequest,
  QuestionAnswers,
  SideChatEvent,
} from "../net/types.js";
import { ApprovalPrompt } from "./approval.js";
import { QuestionPrompt } from "./question.js";
import { formatDuration } from "./subagents.js";
import { colors, dim, editorTheme, formatActivity, italic, markdownTheme } from "./theme.js";

/** Share of the terminal the window may cover; the main thread stays visible above. */
const HEIGHT_SHARE = 0.6;
/** Even a short terminal gets a usable window. */
const MIN_ROWS = 10;

export interface SideChatHandlers {
  onSubmit: (text: string) => void;
  onApprovalDecision: (requestId: string, decision: ApprovalDecision) => void;
  onQuestionAnswer: (requestId: string, answers: QuestionAnswers) => void;
  onQuestionDismiss: (requestId: string) => void;
}

/**
 * The side chat window: a floating panel over the bottom of the screen with
 * the side chat's transcript (its tail; PgUp/PgDn scroll) and its own prompt.
 * Approvals and questions of the side chat take over that prompt, like the
 * main thread's do. The App owns the overlay and the Esc/Ctrl+C keys.
 */
export class SideChatPanel implements Component, Focusable {
  readonly editor: Editor;
  private input: Component;
  private focusedState = false;
  /** Transcript blocks; consecutive activities sit together, anything else gets a blank line. */
  private blocks: { component: Component; activity: boolean }[] = [];
  private assistant = new Map<string, Markdown>();
  private activities = new Map<string, Text>();
  /** Latest reasoning line; shown only while a turn runs. */
  private thinking: string | undefined;
  /** Epoch ms the running turn started; undefined while idle. */
  private runningSince: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private request: PendingRequest | undefined;
  private answered = new Set<string>();
  private noted = new Set<string>();
  /** Lines scrolled up from the bottom; 0 follows the newest output. */
  private scroll = 0;
  /** Transcript rows the last render had room for (PgUp/PgDn step). */
  private room = MIN_ROWS;
  /** Set while the main thread waits on an approval/question of its own. */
  private mainNotice: string | undefined;

  constructor(
    private readonly tui: TUI,
    private readonly handlers: SideChatHandlers,
  ) {
    this.editor = new Editor(tui, editorTheme);
    this.editor.onSubmit = (text) => {
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      this.editor.setText("");
      this.editor.addToHistory(trimmed);
      this.addUserMessage(trimmed);
      handlers.onSubmit(trimmed);
    };
    this.input = this.editor;
  }

  get focused(): boolean {
    return this.focusedState;
  }

  set focused(value: boolean) {
    this.focusedState = value;
    if (isFocusable(this.input)) this.input.focused = value;
  }

  isRunning(): boolean {
    return this.runningSince !== undefined;
  }

  /** An approval or question has the keys (Esc answers it, not the window). */
  showsRequest(): boolean {
    return this.input !== this.editor;
  }

  setMainNotice(text: string | undefined): void {
    if (text === this.mainNotice) return;
    this.mainNotice = text;
    this.tui.requestRender();
  }

  addUserMessage(text: string): void {
    this.scroll = 0;
    this.addBlock(new Text(colors.user("❯ ") + text, 0, 0));
  }

  apply(event: SideChatEvent): void {
    switch (event.type) {
      case "user":
        this.addUserMessage(event.text);
        return;
      case "assistant": {
        this.thinking = undefined;
        const existing = this.assistant.get(event.messageId);
        if (existing) existing.setText(event.text);
        else {
          const md = new Markdown(event.text, 0, 0, markdownTheme);
          this.assistant.set(event.messageId, md);
          this.addBlock(md);
        }
        break;
      }
      case "reasoning": {
        if (!this.isRunning()) return;
        const last = event.text.trim().split("\n").findLast((line) => line.trim().length > 0);
        this.thinking = last?.trim();
        break;
      }
      case "activity": {
        const rendered = formatActivity(event.line, event.tone, event.body);
        const existing = this.activities.get(event.key);
        if (existing) existing.setText(rendered);
        else {
          const text = new Text(rendered, 0, 0);
          this.activities.set(event.key, text);
          this.addBlock(text, true);
        }
        break;
      }
      case "state":
        this.setRunning(event.runningSince);
        break;
      case "request":
        this.setRequest(event.request);
        break;
      case "error":
        this.addBlock(new Text(colors.error(event.text), 0, 0));
        break;
    }
    this.tui.requestRender();
  }

  /** Stop timers; the overlay is going away. */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  invalidate(): void {
    for (const block of this.blocks) block.component.invalidate();
    this.input.invalidate();
  }

  render(width: number): string[] {
    const inner = Math.max(10, width - 2);
    const body: string[] = [];
    this.blocks.forEach((block, index) => {
      if (index > 0 && !(block.activity && this.blocks[index - 1]!.activity)) body.push("");
      body.push(...block.component.render(inner).map((line) => ` ${line}`));
    });
    if (this.thinking && this.isRunning()) {
      body.push(` ${truncateToWidth(italic(dim(this.thinking)), inner)}`);
    }
    const inputLines = this.input.render(width);
    const footer = this.footer(width);
    const maxRows = Math.max(MIN_ROWS, Math.floor(this.tui.terminal.rows * HEIGHT_SHARE));
    this.room = Math.max(1, maxRows - 1 - footer.length - inputLines.length);
    this.scroll = Math.min(this.scroll, Math.max(0, body.length - this.room));
    const end = body.length - this.scroll;
    const start = Math.max(0, end - this.room);
    const shown = body.slice(start, end);
    return [this.header(width, start, this.scroll), ...shown, ...footer, ...inputLines];
  }

  handleInput(data: string): void {
    if (this.input === this.editor && (matchesKey(data, "pageUp") || matchesKey(data, "pageDown"))) {
      const step = Math.max(1, this.room - 1);
      this.scroll = Math.max(0, this.scroll + (matchesKey(data, "pageUp") ? step : -step));
      this.tui.requestRender();
      return;
    }
    this.input.handleInput?.(data);
    this.tui.requestRender();
  }

  private header(width: number, hiddenAbove: number, hiddenBelow: number): string {
    const more = [hiddenAbove > 0 ? `↑ ${hiddenAbove}` : "", hiddenBelow > 0 ? `↓ ${hiddenBelow}` : ""]
      .filter(Boolean)
      .join(" ");
    const title = colors.accent("── side chat ") + (more ? dim(`· ${more} more lines (PgUp/PgDn) `) : "");
    const fill = Math.max(0, width - visibleWidth(title));
    return truncateToWidth(title + colors.muted("─".repeat(fill)), width);
  }

  private footer(width: number): string[] {
    const lines: string[] = [];
    if (this.mainNotice) lines.push(truncateToWidth(colors.warn(this.mainNotice), width));
    if (this.runningSince !== undefined) {
      const elapsed = formatDuration(Date.now() - this.runningSince);
      lines.push(truncateToWidth(colors.accent("Working… ") + dim(`(${elapsed} · esc to interrupt)`), width));
    } else if (this.input === this.editor) {
      lines.push(truncateToWidth(dim("Enter ask · Esc close (it stays; /side reopens) · PgUp/PgDn scroll"), width));
    }
    return lines;
  }

  private addBlock(component: Component, activity = false): void {
    this.blocks.push({ component, activity });
    this.tui.requestRender();
  }

  private setRunning(since: string | undefined): void {
    if (since === undefined) {
      this.runningSince = undefined;
      this.thinking = undefined;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    const parsed = Date.parse(since);
    this.runningSince = Number.isFinite(parsed) ? parsed : (this.runningSince ?? Date.now());
    this.timer ??= setInterval(() => this.tui.requestRender(), 1000);
  }

  private setRequest(request: PendingRequest | undefined): void {
    this.request = request && !this.answered.has(request.requestId) ? request : undefined;
    const shown = this.input instanceof ApprovalPrompt || this.input instanceof QuestionPrompt ? this.input : undefined;
    const current = this.request;
    if (!current) {
      if (shown) this.swapInput(this.editor);
      return;
    }
    if (shown?.request.requestId === current.requestId) return;
    const answered = (echo: string, declined: boolean) => {
      this.answered.add(current.requestId);
      this.request = undefined;
      this.addBlock(new Text((declined ? colors.error : colors.user)(`  ⎿ ${echo}`), 0, 0), true);
      this.swapInput(this.editor);
    };
    switch (current.kind) {
      case "approval":
        this.swapInput(
          new ApprovalPrompt(current, (decision) => {
            const label = current.options.find((option) => option.decision === decision)?.label ?? decision;
            answered(label, decision === "decline" || decision === "cancel");
            this.handlers.onApprovalDecision(current.requestId, decision);
          }),
        );
        return;
      case "question":
        this.swapInput(
          new QuestionPrompt(
            current,
            (answers) => {
              const echo = current.questions
                .map((question) => {
                  const answer = answers[question.id];
                  return typeof answer === "string" ? answer : (answer ?? []).join(", ");
                })
                .join(" · ");
              answered(echo, false);
              this.handlers.onQuestionAnswer(current.requestId, answers);
            },
            () => {
              answered("Dismissed", true);
              this.handlers.onQuestionDismiss(current.requestId);
            },
          ),
        );
        return;
      case "secret":
      case "unsupported":
        // Secret cards stay with the main window's flow; point at the app instead.
        if (shown) this.swapInput(this.editor);
        if (!this.noted.has(current.requestId)) {
          this.noted.add(current.requestId);
          this.addBlock(new Text(`${colors.warn(`⏺ ${current.title}`)} — answer it in the T3 Code app`, 0, 0), true);
        }
        return;
    }
  }

  private swapInput(next: Component): void {
    if (isFocusable(this.input)) this.input.focused = false;
    this.input = next;
    if (isFocusable(next)) next.focused = this.focusedState;
    this.tui.requestRender();
  }
}
