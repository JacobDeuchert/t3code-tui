import {
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  type SlashCommand,
} from "@earendil-works/pi-tui";

export const SLASH_COMMANDS = [
  { name: "resume", description: "Resume a different thread in this folder" },
  { name: "new", description: "Start a new thread in this folder" },
  { name: "model", description: "Switch to one of your favorite models" },
  { name: "status", description: "Show connection, thread, model and key bindings" },
] as const satisfies readonly SlashCommand[];

export type SlashCommandName = (typeof SLASH_COMMANDS)[number]["name"];

/** The command a submitted prompt invokes, if it is exactly one known `/name`. */
export function parseSlashCommand(text: string): SlashCommandName | undefined {
  const match = /^\/([a-z-]+)$/.exec(text.trim());
  return SLASH_COMMANDS.find((command) => command.name === match?.[1])?.name;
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
