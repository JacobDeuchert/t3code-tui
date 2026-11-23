import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import type { SubagentInfo, SubagentStatus } from "../net/types.js";
import { bold, colors, dim } from "./theme.js";

/** Subagent rows shown at once; the window follows the cursor. */
const MAX_ROWS = 6;

const ICON: Record<SubagentStatus, string> = {
  running: colors.accent("●"),
  done: colors.user("✓"),
  failed: colors.error("✗"),
  stopped: dim("◼"),
};

/** "45s" / "3m05s" / "1h02m". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

/**
 * The attached thread's subagents, below the status line (like Claude Code's
 * task list). ↓ from an empty prompt focuses it; Enter shows the selected
 * subagent's transcript, or the main thread again from the "main" row.
 * Index 0 is the main thread, i > 0 is `rows[i - 1]`.
 */
export class SubagentPanel implements Component {
  private rows: readonly SubagentInfo[] = [];
  /** Subagent whose transcript is shown; undefined = the main thread. */
  private viewingRow: SubagentInfo | undefined;
  private get viewing(): string | undefined {
    return this.viewingRow?.threadId;
  }
  /** Selected index while focused; undefined = not focused. */
  private cursor: number | undefined;

  setRows(rows: readonly SubagentInfo[]): void {
    this.rows = rows;
    const viewed = rows.find((row) => row.threadId === this.viewing);
    if (viewed) this.viewingRow = viewed;
    if (this.cursor !== undefined) {
      this.cursor = Math.min(this.cursor, rows.length);
      if (rows.length === 0) this.cursor = undefined;
    }
  }

  setViewing(row: SubagentInfo | undefined): void {
    this.viewingRow = row;
  }

  /** The subagent being viewed; undefined = the main thread. */
  getViewing(): SubagentInfo | undefined {
    return this.viewingRow;
  }

  /** Worth showing: there are subagents, or one is being viewed. */
  isVisible(): boolean {
    return this.rows.length > 0 || this.viewing !== undefined;
  }

  isFocused(): boolean {
    return this.cursor !== undefined;
  }

  /** Focus on the viewed row (else the first subagent); false when there's nothing to pick. */
  focus(): boolean {
    if (this.rows.length === 0) return false;
    const viewed = this.rows.findIndex((row) => row.threadId === this.viewing);
    this.cursor = viewed >= 0 ? viewed + 1 : 1;
    return true;
  }

  blur(): void {
    this.cursor = undefined;
  }

  /** Move the cursor; moving up past the main row blurs (back to the prompt). */
  move(delta: number): void {
    if (this.cursor === undefined) return;
    const next = this.cursor + delta;
    this.cursor = next < 0 ? undefined : Math.min(next, this.rows.length);
  }

  /** The selected row: a subagent, or `row: undefined` for the main thread. */
  selected(): { row: SubagentInfo | undefined } | undefined {
    if (this.cursor === undefined) return undefined;
    return { row: this.cursor === 0 ? undefined : this.rows[this.cursor - 1] };
  }

  render(width: number, now = Date.now()): string[] {
    if (!this.isVisible()) return [];
    const focused = this.cursor !== undefined;
    const lines: string[] = [];
    const line = (index: number, text: string) => {
      const pointer = this.cursor === index ? colors.accent("❯ ") : "  ";
      lines.push(truncateToWidth(pointer + text, width));
    };

    // The main row matters only while choosing or away from the main thread.
    if (focused || this.viewing !== undefined) {
      const viewed = this.viewing === undefined;
      const label = viewed ? bold("main thread") : "main thread";
      line(0, `${colors.muted("◆")} ${label}${viewed ? "" : dim(" · esc to return")}`);
    }

    const total = this.rows.length;
    const anchor = this.cursor ?? Math.max(1, this.rows.findIndex((row) => row.threadId === this.viewing) + 1);
    const start = Math.max(0, Math.min(anchor - Math.ceil(MAX_ROWS / 2), total - MAX_ROWS));
    const end = Math.min(total, start + MAX_ROWS);
    if (start > 0) lines.push(dim(`    ↑ ${start} more`));
    for (let i = start; i < end; i++) {
      const row = this.rows[i]!;
      const viewed = row.threadId === this.viewing;
      const elapsed =
        row.startedAt === undefined ? undefined : formatDuration((row.completedAt ?? now) - row.startedAt);
      const details = [elapsed, row.status === "running" ? row.progress : undefined, viewed ? "viewing" : undefined]
        .filter(Boolean)
        .join(" · ");
      line(i + 1, `${ICON[row.status]} ${viewed ? bold(row.title) : row.title}${details ? dim(` · ${details}`) : ""}`);
    }
    if (end < total) lines.push(dim(`    ↓ ${total - end} more`));

    if (focused) lines.push(dim("  ↑↓ select · enter view · esc cancel"));
    else if (this.viewing === undefined) lines.push(dim("  ↓ to view subagents"));
    return lines;
  }

  invalidate(): void {}
}
