import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { bold, colors, dim } from "./theme.js";

export interface WelcomeInfo {
  title: string;
  /** Label/value rows, e.g. ["server", "http://localhost:3773"]. */
  rows: ReadonlyArray<readonly [string, string]>;
  /** Free-form hint lines below the rows (key bindings). */
  hints: readonly string[];
}

const MAX_WIDTH = 80;

/** Rounded box shown once at startup; scrolls away with the transcript. */
export class Welcome implements Component {
  constructor(private readonly info: WelcomeInfo) {}

  invalidate(): void {}

  render(width: number): string[] {
    const labelWidth = Math.max(0, ...this.info.rows.map(([label]) => label.length));
    const body = [
      ...this.info.rows.map(([label, value]) => dim(label.padEnd(labelWidth)) + "  " + value),
      ...(this.info.hints.length > 0 ? [""] : []),
      ...this.info.hints.map((hint) => dim(hint)),
    ];
    const title = ` ${bold(colors.accent(this.info.title))} `;
    const contentWidth = Math.max(visibleWidth(title) + 1, ...body.map(visibleWidth));
    const inner = Math.max(0, Math.min(contentWidth, Math.min(width, MAX_WIDTH) - 4));
    const border = colors.muted;
    const titleFill = Math.max(0, inner + 1 - visibleWidth(title));
    const lines = [
      border("╭─") + truncateToWidth(title, inner + 1) + border("─".repeat(titleFill) + "╮"),
      ...body.map((line) => {
        const cut = truncateToWidth(line, inner);
        return border("│ ") + cut + " ".repeat(inner - visibleWidth(cut)) + border(" │");
      }),
      border("╰" + "─".repeat(inner + 2) + "╯"),
    ];
    return ["", ...lines];
  }
}
