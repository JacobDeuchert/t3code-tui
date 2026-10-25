import {
  type Component,
  type Focusable,
  fuzzyFilter,
  getKeybindings,
  Input,
  SelectList,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { ThreadCandidate, ThreadState } from "../net/types.js";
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
 * Resume picker: type to fuzzy-filter thread titles, ↑↓ to move, Enter to
 * attach, Esc to cancel. The filter input keeps the cursor; arrows/Enter/Esc
 * go to the list.
 */
export class ThreadPicker implements Component, Focusable {
  private input = new Input();
  private list: SelectList;
  private _focused = false;

  constructor(
    private readonly candidates: readonly ThreadCandidate[],
    private readonly onPick: (id: string) => void,
    private readonly onCancel: () => void,
  ) {
    this.list = this.buildList(candidates);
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
    const header = bold("Resume a thread") + dim("  type to filter · ↑↓ move · Enter attach · Esc cancel");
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
        query.trim() === "" ? this.candidates : fuzzyFilter([...this.candidates], query, (c) => c.title),
      );
    }
  }

  private buildList(candidates: readonly ThreadCandidate[]): SelectList {
    const now = Date.now();
    const list = new SelectList(
      candidates.map((candidate) => {
        const badge = STATE_BADGE[candidate.state];
        return {
          value: candidate.id,
          label: candidate.title,
          description: [badge, formatAge(candidate.activeAt, now), candidate.model]
            .filter(Boolean)
            .join(" · "),
        };
      }),
      MAX_VISIBLE,
      selectListTheme,
      { maxPrimaryColumnWidth: 60 },
    );
    list.onSelect = (item) => this.onPick(item.value);
    list.onCancel = () => this.onCancel();
    return list;
  }
}
