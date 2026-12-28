import {
  type Component,
  type Focusable,
  fuzzyFilter,
  getKeybindings,
  Input,
  SelectList,
  type SelectItem,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { ModelCandidate, ThreadCandidate, ThreadState } from "../net/types.js";
import { bold, colors, dim, selectListTheme } from "./theme.js";

const MAX_VISIBLE = 10;

const STATE_BADGE: Partial<Record<ThreadState, string>> = {
  running: colors.accent("running"),
  blocked: colors.warn("blocked"),
  error: colors.error("error"),
};

export function formatAge(ms: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Resume picker rows: thread title, then state, age and model. Unsettled
 * threads come first, settled ones below (each group keeps its order) and
 * marked with a check.
 */
export function threadItems(candidates: readonly ThreadCandidate[], now = Date.now()): SelectItem[] {
  const ordered = [
    ...candidates.filter((candidate) => !candidate.settled),
    ...candidates.filter((candidate) => candidate.settled),
  ];
  return ordered.map((candidate) => ({
    value: candidate.id,
    label: candidate.settled ? `✓ ${candidate.title}` : candidate.title,
    description: [
      candidate.settled && colors.muted("settled"),
      STATE_BADGE[candidate.state],
      formatAge(candidate.activeAt, now),
      candidate.model,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}

/** `/model` rows, valued by index: label, then effort and why it can't apply in place. */
export function modelItems(candidates: readonly ModelCandidate[]): SelectItem[] {
  return candidates.map((candidate, index) => ({
    value: String(index),
    label: (candidate.current ? "● " : "  ") + candidate.label,
    description: [
      candidate.effort && `effort ${candidate.effort}`,
      candidate.unavailable && colors.error(candidate.unavailable),
      candidate.needsNewThread && colors.warn(`new thread — ${candidate.needsNewThread}`),
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}

/**
 * Inline picker in place of the prompt: type to fuzzy-filter labels, ↑↓ to
 * move, Enter to pick, Esc to cancel. The filter input keeps the cursor;
 * arrows/Enter/Esc go to the list.
 */
export class Picker implements Component, Focusable {
  private input = new Input();
  private list: SelectList;
  private _focused = false;

  constructor(
    private readonly header: string,
    private readonly items: readonly SelectItem[],
    private readonly onPick: (value: string) => void,
    private readonly onCancel: () => void,
    initialValue?: string,
  ) {
    this.list = this.buildList(items);
    const index = items.findIndex((item) => item.value === initialValue);
    if (index >= 0) this.list.setSelectedIndex(index);
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.input.focused = value;
  }

  invalidate(): void {
    this.input.invalidate();
    this.list.invalidate();
  }

  render(width: number): string[] {
    const header = bold(this.header) + dim("  type to filter · ↑↓ move · Enter pick · Esc cancel");
    return [
      "",
      truncateToWidth(header, width),
      ...this.input.render(width),
      ...this.list.render(width),
    ];
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (
      kb.matches(data, "tui.select.up") ||
      kb.matches(data, "tui.select.down") ||
      kb.matches(data, "tui.select.confirm") ||
      kb.matches(data, "tui.select.cancel")
    ) {
      this.list.handleInput(data);
      return;
    }
    const before = this.input.getValue();
    this.input.handleInput(data);
    const query = this.input.getValue();
    if (query !== before) {
      this.list = this.buildList(
        query.trim() === "" ? this.items : fuzzyFilter([...this.items], query, (item) => item.label),
      );
    }
  }

  private buildList(items: readonly SelectItem[]): SelectList {
    const list = new SelectList([...items], MAX_VISIBLE, selectListTheme, {
      maxPrimaryColumnWidth: 60,
    });
    list.onSelect = (item) => this.onPick(item.value);
    list.onCancel = () => this.onCancel();
    return list;
  }
}
