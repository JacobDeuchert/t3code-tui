import { type Component, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { dim, italic } from "./theme.js";

const MAX_LINES = 3;
/** Leading space lines it up with the ⏺ activity lines and the spinner. */
const PREFIX = " ✻ ";

/**
 * The model's latest reasoning, shown live above the spinner. It lives in the
 * bottom stack rather than the transcript, so it never reaches scrollback:
 * each reasoning item replaces the last, and the line goes away once the
 * assistant writes text or the turn ends.
 */
export class ThinkingLine implements Component {
  private key: string | undefined;
  private text = "";

  /** Show `text` for reasoning item `key`; false when nothing visible changed. */
  update(key: string, text: string): boolean {
    const normalized = text.replace(/\s+/gu, " ").trim();
    if (normalized.length === 0 || (key === this.key && normalized === this.text)) return false;
    this.key = key;
    this.text = normalized;
    return true;
  }

  isEmpty(): boolean {
    return this.text.length === 0;
  }

  /** The tail of the reasoning, so a streaming item reads like a ticker. */
  render(width: number): string[] {
    if (this.text.length === 0) return [];
    const indent = " ".repeat(PREFIX.length);
    const lines = wrapTextWithAnsi(this.text, Math.max(1, width - PREFIX.length));
    const shown = lines.length > MAX_LINES ? ["…" + lines.at(-MAX_LINES)!.slice(1), ...lines.slice(1 - MAX_LINES)] : lines;
    return shown.map((line, index) => dim(italic((index === 0 ? PREFIX : indent) + line)));
  }

  invalidate(): void {}
}
