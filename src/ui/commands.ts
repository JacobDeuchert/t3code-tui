import {
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  type SlashCommand,
} from "@earendil-works/pi-tui";

export const SLASH_COMMANDS = [
  { name: "resume", description: "Resume a different thread in this folder" },
  { name: "new", description: "Start a new thread in this folder" },
  { name: "copy-id", description: "Copy this thread's ID to the clipboard" },
  { name: "settle", description: "Settle this thread (mark it done)" },
  { name: "settle-new", description: "Settle this thread and start a new one" },
  { name: "snooze", description: "Snooze this thread: pick a time, or /snooze 2h | 18:00 | monday" },
  { name: "agents", description: "View one of this thread's subagents (Esc returns)" },
  { name: "side", description: "Ask a side question in a side chat: /side <question>, or /side to reopen the last one" },
  { name: "btw", description: "Same as /side: /btw <question>" },
  { name: "model", description: "Switch to one of your favorite models" },
  { name: "permission", description: "Set the permission mode: pick one, or /permission ask | edits | auto | full" },
  { name: "status", description: "Show connection, thread, model and key bindings" },
] as const satisfies readonly SlashCommand[];

export type SlashCommandName = (typeof SLASH_COMMANDS)[number]["name"];

/** Commands that take text after the name; the rest must stand alone. */
const COMMANDS_WITH_ARG: ReadonlySet<SlashCommandName> = new Set(["snooze", "permission", "side", "btw"]);

export interface SlashCommandInvocation {
  name: SlashCommandName;
  arg?: string;
}

/** The command a submitted prompt invokes: one known `/name`, plus an argument where it takes one. */
export function parseSlashCommand(text: string): SlashCommandInvocation | undefined {
  const match = /^\/([a-z-]+)(?:\s+(.+))?$/s.exec(text.trim());
  const name = SLASH_COMMANDS.find((command) => command.name === match?.[1])?.name;
  if (!name) return undefined;
  const arg = match?.[2];
  if (arg === undefined) return { name };
  return COMMANDS_WITH_ARG.has(name) ? { name, arg } : undefined;
}

/**
 * Slash-command completion only: pi-tui's combined provider would also offer
 * `@` and Tab file-path completion, which t3code prompts don't use.
 */
export class SlashCommandProvider extends CombinedAutocompleteProvider {
  constructor() {
    super([...SLASH_COMMANDS], process.cwd(), null);
  }

  override async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
    if (cursorLine !== 0 || !before.startsWith("/") || before.includes(" ")) return null;
    return super.getSuggestions(lines, cursorLine, cursorCol, { signal: options.signal });
  }

  override shouldTriggerFileCompletion(): boolean {
    return false;
  }
}
