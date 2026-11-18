import {
  type Component,
  type Focusable,
  getKeybindings,
  SelectList,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { ApprovalDecision, ApprovalRequest } from "../net/types.js";
import { bold, colors, dim, selectListTheme } from "./theme.js";

/** Long commands/diffs stay readable without pushing the choices off screen. */
const MAX_DETAIL_LINES = 12;

/** What Esc answers: the plain "no", else whatever declines or cancels. */
export function escapeDecision(request: ApprovalRequest): ApprovalDecision | undefined {
  const decisions = request.options.map((option) => option.decision);
  return decisions.find((d) => d === "decline") ?? decisions.find((d) => d === "cancel");
}

/**
 * Approval prompt in place of the editor: what the agent wants to do, then
 * numbered choices. ↑↓/Enter or the number picks; Esc denies.
 */
export class ApprovalPrompt implements Component, Focusable {
  focused = false;
  private list: SelectList;

  constructor(
    readonly request: ApprovalRequest,
    private readonly onDecide: (decision: ApprovalDecision) => void,
  ) {
    this.list = new SelectList(
      request.options.map((option, index) => ({
        value: option.decision,
        label: `${index + 1}. ${option.label}`,
        ...(option.warning ? { description: colors.warn(option.warning) } : {}),
      })),
      request.options.length,
      selectListTheme,
      { maxPrimaryColumnWidth: 60 },
    );
    this.list.onSelect = (item) => this.onDecide(item.value as ApprovalDecision);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number): string[] {
    const inner = Math.max(10, width - 2);
    const lines = ["", truncateToWidth(bold(colors.warn(`⏺ ${this.request.title}`)), width)];
    if (this.request.detail) {
      const wrapped = this.request.detail.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner));
      const shown = wrapped.slice(0, MAX_DETAIL_LINES).map((line) => `  ${line}`);
      if (wrapped.length > MAX_DETAIL_LINES) {
        shown.push(dim(`  … ${wrapped.length - MAX_DETAIL_LINES} more lines`));
      }
      lines.push(...shown);
    }
    if (this.request.reason) {
      lines.push(...wrapTextWithAnsi(this.request.reason, inner).map((line) => dim(`  ${line}`)));
    }
    lines.push("", ...this.list.render(width));
    const esc = escapeDecision(this.request) ? " · Esc deny" : "";
    lines.push(truncateToWidth(dim(`↑↓ move · Enter pick · 1-${this.request.options.length} choose${esc}`), width));
    return lines;
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (kb.matches(data, "tui.select.cancel")) {
      const decision = escapeDecision(this.request);
      if (decision) this.onDecide(decision);
      return;
    }
    if (/^[1-9]$/.test(data)) {
      const option = this.request.options[Number(data) - 1];
      if (option) this.onDecide(option.decision);
      return;
    }
    this.list.handleInput(data);
  }
}
