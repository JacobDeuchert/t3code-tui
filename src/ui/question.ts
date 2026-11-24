import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  SelectList,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Question, QuestionAnswers, QuestionRequest } from "../net/types.js";
import { bold, colors, dim, selectListTheme } from "./theme.js";

/** Select-list value of the "type an answer" row; option rows use their index. */
const TYPE_ROW = "type";

/** What an option submits: its value, else its label (upstream resolvePendingUserInputOptionValue). */
export const optionValue = (option: Question["options"][number]) => option.value ?? option.label;

/**
 * Questions in place of the editor, one at a time: numbered options, plus a
 * typed answer when the question allows one. Multi-select toggles with Space
 * and confirms with Enter. Esc steps back a question, or dismisses when the
 * provider allows it.
 */
export class QuestionPrompt implements Component, Focusable {
  focused = false;
  private index = 0;
  private readonly answers: Record<string, string | readonly string[]> = {};
  /** Multi-select picks of the current question, by option index. */
  private picked = new Set<number>();
  private list!: SelectList;
  /** Set while typing a free-form answer. */
  private typing: Input | undefined;

  constructor(
    readonly request: QuestionRequest,
    private readonly onAnswer: (answers: QuestionAnswers) => void,
    private readonly onDismiss: () => void,
  ) {
    this.load();
  }

  private get question(): Question {
    return this.request.questions[this.index]!;
  }

  /** Show the current question: its options, or straight to typing when it has none. */
  private load(selected = 0): void {
    const question = this.question;
    this.typing = undefined;
    if (question.options.length === 0) {
      this.startTyping();
      return;
    }
    const items = question.options.map((option, i) => ({
      value: String(i),
      label: `${i + 1}. ${question.multiSelect ? (this.picked.has(i) ? "[x] " : "[ ] ") : ""}${option.label}`,
      ...(option.description ? { description: option.description } : {}),
    }));
    if (question.allowCustomAnswer) items.push({ value: TYPE_ROW, label: `${items.length + 1}. Type an answer…` });
    this.list = new SelectList(items, Math.min(items.length, 9), selectListTheme, { maxPrimaryColumnWidth: 50 });
    this.list.setSelectedIndex(selected);
    this.list.onSelect = (item) => this.choose(item.value);
  }

  private startTyping(): void {
    const input = new Input();
    input.onSubmit = (text) => {
      if (text.trim().length > 0) this.record(text.trim());
    };
    this.typing = input;
  }

  private choose(value: string): void {
    if (value === TYPE_ROW) {
      this.startTyping();
      return;
    }
    const question = this.question;
    const i = Number(value);
    if (question.multiSelect) {
      if (this.picked.has(i)) this.picked.delete(i);
      else this.picked.add(i);
      this.load(i);
      return;
    }
    const option = question.options[i];
    if (option) this.record(optionValue(option));
  }

  /** Keep this question's answer and go on; the last one sends them all. */
  private record(answer: string | readonly string[]): void {
    this.answers[this.question.id] = answer;
    if (this.index + 1 >= this.request.questions.length) {
      this.onAnswer({ ...this.answers });
      return;
    }
    this.index += 1;
    this.picked = new Set();
    this.load();
  }

  invalidate(): void {
    this.list?.invalidate();
    this.typing?.invalidate();
  }

  render(width: number): string[] {
    const inner = Math.max(10, width - 2);
    const question = this.question;
    const total = this.request.questions.length;
    const counter = total > 1 ? ` ${this.index + 1}/${total}` : "";
    const lines = ["", truncateToWidth(bold(colors.warn(`⏺ Question${counter} · ${question.header}`)), width)];
    lines.push(...wrapTextWithAnsi(question.question, inner).map((line) => `  ${line}`));
    lines.push("");
    if (this.typing) {
      this.typing.focused = this.focused;
      lines.push(...this.typing.render(width));
      const back = question.options.length > 0 ? " · Esc back to options" : this.escHint();
      lines.push("", truncateToWidth(dim(`Enter answer${back}`), width));
      return lines;
    }
    lines.push(...this.list.render(width));
    const keys = question.multiSelect
      ? `↑↓ move · Space/Enter toggle · ${this.picked.size > 0 ? "Tab confirm" : "pick one or more"}`
      : `↑↓ move · Enter pick · 1-${Math.min(9, question.options.length + (question.allowCustomAnswer ? 1 : 0))} choose`;
    lines.push(truncateToWidth(dim(keys + this.escHint()), width));
    return lines;
  }

  private escHint(): string {
    if (this.index > 0) return " · Esc previous question";
    return this.request.dismissible ? " · Esc dismiss" : "";
  }

  handleInput(data: string): void {
    if (this.typing) {
      if (matchesKey(data, "escape")) {
        if (this.question.options.length > 0) this.load();
        else this.back();
        return;
      }
      this.typing.handleInput(data);
      return;
    }
    if (matchesKey(data, "escape")) {
      this.back();
      return;
    }
    const question = this.question;
    if (question.multiSelect) {
      if (matchesKey(data, "tab") && this.picked.size > 0) {
        const picks = [...this.picked].sort((a, b) => a - b).map((i) => optionValue(question.options[i]!));
        this.record(picks);
        return;
      }
      if (data === " ") {
        const selected = this.list.getSelectedItem();
        if (selected) this.choose(selected.value);
        return;
      }
    }
    if (/^[1-9]$/.test(data)) {
      const n = Number(data) - 1;
      if (n < question.options.length) this.choose(String(n));
      else if (n === question.options.length && question.allowCustomAnswer) this.choose(TYPE_ROW);
      return;
    }
    this.list.handleInput(data);
  }

  private back(): void {
    if (this.index > 0) {
      this.index -= 1;
      delete this.answers[this.question.id];
      this.picked = new Set();
      this.load();
      return;
    }
    if (this.request.dismissible) this.onDismiss();
  }
}
