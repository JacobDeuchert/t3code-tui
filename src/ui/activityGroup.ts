import type { ActivityGroup } from "../net/types.js";

const MAX_LINE_LENGTH = 120;

/**
 * Consecutive same-label tool calls folded into one transcript line:
 * "Bash ×20 · git status" — count plus the most recently started call.
 */
export class ActivityGroupLine {
  /** Insertion order = call order; updates keep a call's position. */
  private members = new Map<string, ActivityGroup>();
  private lastKey: string | undefined;

  constructor(readonly label: string) {}

  has(key: string): boolean {
    return this.members.has(key);
  }

  upsert(key: string, group: ActivityGroup): void {
    if (!this.members.has(key)) this.lastKey = key;
    this.members.set(key, group);
  }

  render(): string {
    const last = this.lastKey === undefined ? undefined : this.members.get(this.lastKey);
    const count = this.members.size;
    let line = this.label + (count > 1 ? ` ×${count}` : "") + (last?.suffix ?? "");
    if (count > 1) {
      let failed = 0;
      for (const member of this.members.values()) if (member.failed) failed += 1;
      if (failed > 0) line += ` (${failed} failed)`;
    }
    return line.length <= MAX_LINE_LENGTH ? line : `${line.slice(0, MAX_LINE_LENGTH - 1).trimEnd()}…`;
  }
}
