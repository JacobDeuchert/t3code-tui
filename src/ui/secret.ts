import {
  type Component,
  CURSOR_MARKER,
  type Focusable,
  getCapabilities,
  hyperlink,
  Input,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { SecretAnswer, SecretRequest } from "../net/types.js";
import { bold, colors, dim } from "./theme.js";

const MASK = "•";

/** What a masked field shows: one dot per character, capped to the width. */
export function maskedLine(length: number, width: number, focused: boolean): string {
  const prompt = "> ";
  const room = Math.max(0, width - prompt.length - 1);
  const shown = Math.min(length, room);
  const more = length > room ? dim("…") : "";
  return prompt + MASK.repeat(shown) + more + (focused ? `${CURSOR_MARKER}\x1b[7m \x1b[27m` : "");
}

/**
 * Secret card in place of the editor: what the agent wants and why, then one
 * input per value. Secret values show as dots and never reach the transcript.
 * Enter moves to the next empty field or saves; Esc declines.
 */
export class SecretPrompt implements Component, Focusable {
  focused = false;
  private readonly inputs: Input[];
  private index = 0;
  private hint: string | undefined;

  constructor(
    readonly request: SecretRequest,
    private readonly onAnswer: (answer: SecretAnswer) => void,
    /** Shown above the inputs, e.g. why the previous save failed. */
    error?: string,
  ) {
    this.inputs = request.inputs.map(() => new Input());
    this.hint = error;
  }

  invalidate(): void {
    for (const input of this.inputs) input.invalidate();
  }

  render(width: number): string[] {
    const inner = Math.max(10, width - 2);
    const wrap = (text: string) => wrapTextWithAnsi(text, inner).map((line) => `  ${line}`);
    const request = this.request;
    const lines = ["", truncateToWidth(bold(colors.warn(`⏺ Secret · ${request.title}`)), width)];
    if (request.reason) lines.push(...wrap(request.reason));
    if (request.url) {
      const link = getCapabilities().hyperlinks ? hyperlink(request.url, request.url) : request.url;
      lines.push(truncateToWidth(`  ${dim("get it:")} ${colors.accent(link)}`, width));
    }
    lines.push(...wrap(dim(request.privacy)));
    if (this.hint) lines.push(...wrap(colors.error(this.hint)));
    const several = request.inputs.length > 1;
    request.inputs.forEach((field, i) => {
      const input = this.inputs[i]!;
      const active = i === this.index;
      input.focused = this.focused && active;
      lines.push("");
      if (several || field.label !== request.title) {
        lines.push(truncateToWidth(active ? colors.accent(field.label) : dim(field.label), width));
      }
      const value = input.getValue();
      if (value.length === 0 && field.placeholder) {
        const cursor = input.focused ? `${CURSOR_MARKER}\x1b[7m \x1b[27m` : "";
        lines.push(truncateToWidth(`> ${cursor}${dim(field.placeholder)}`, width));
      } else if (field.secret) {
        lines.push(maskedLine(value.length, width, input.focused));
      } else {
        lines.push(...input.render(width));
      }
    });
    const move = several ? " · Tab next field" : "";
    lines.push("", truncateToWidth(dim(`Enter save${move} · Esc decline`), width));
    return lines;
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) {
      this.onAnswer({ type: "decline" });
      return;
    }
    const count = this.inputs.length;
    if (matchesKey(data, "tab") || matchesKey(data, "down")) {
      this.index = (this.index + 1) % count;
      return;
    }
    if (matchesKey(data, "shift+tab") || matchesKey(data, "up")) {
      this.index = (this.index - 1 + count) % count;
      return;
    }
    if (matchesKey(data, "enter")) {
      this.submit();
      return;
    }
    this.hint = undefined;
    this.inputs[this.index]!.handleInput(data);
  }

  private submit(): void {
    const values = this.inputs.map((input) => input.getValue().trim());
    // Enter on a filled field moves on to the next empty one before saving.
    const empty = values.findIndex((value, i) => value.length === 0 && i >= this.index);
    const firstEmpty = empty >= 0 ? empty : values.findIndex((value) => value.length === 0);
    if (firstEmpty >= 0) {
      if (firstEmpty === this.index) this.hint = "Enter a value, or Esc to decline.";
      this.index = firstEmpty;
      return;
    }
    this.onAnswer({
      type: "save",
      values: Object.fromEntries(this.request.inputs.map((field, i) => [field.key, values[i]!])),
    });
  }
}
