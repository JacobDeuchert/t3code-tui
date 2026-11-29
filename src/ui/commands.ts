import {
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  type SlashCommand,
} from "@earendil-works/pi-tui";

export const SLASH_COMMANDS = [
  { name: "resume", description: "Resume another thread" },
  { name: "new", description: "Start a new thread" },
  { name: "new-settle", description: "Settle and start a new thread" },
  { name: "copy-id", description: "Copy the thread ID" },
  { name: "settle", description: "Mark this thread done" },
  { name: "snooze", description: "Snooze this thread [2h | 18:00 | monday]" },
  { name: "agents", description: "View a subagent" },
  { name: "side", description: "Side chat [question]" },
  { name: "btw", description: "Alias for /side" },
  { name: "side-resume", description: "Reopen one of this thread's side chats" },
  { name: "model", description: "Switch model" },
  { name: "effort", description: "Reasoning effort [low | medium | high | …]" },
  { name: "permission", description: "Permission mode [ask | edits | auto | full]" },
  { name: "status", description: "Connection, thread and model" },
  { name: "help", description: "Keys and commands" },
] as const satisfies readonly SlashCommand[];

export type SlashCommandName = (typeof SLASH_COMMANDS)[number]["name"];

/** Commands that take text after the name; the rest must stand alone. */
const COMMANDS_WITH_ARG: ReadonlySet<SlashCommandName> = new Set([
  "snooze",
  "permission",
  "effort",
  "side",
  "btw",
]);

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
