import {
  type AutocompleteItem,
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  fuzzyFilter,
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

/** Sent to the server as a prompt, which runs it as the provider's own goal. */
export const GOAL_COMMAND: SlashCommand = {
  name: "goal",
  description: "Goal the agent keeps working toward [objective | clear | pause | resume]",
};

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

/** A provider skill the prompt completes as `$name`. */
export interface CompletableSkill {
  name: string;
  description?: string;
}

/** A `$` mention being typed at the cursor. */
const SKILL_PREFIX = /(?:^|\s)(\$[a-zA-Z0-9:_-]*)$/;

function skillItem(skill: CompletableSkill): AutocompleteItem {
  const value = `$${skill.name}`;
  return skill.description
    ? { value, label: value, description: skill.description }
    : { value, label: value };
}

function commandItem(command: SlashCommand): AutocompleteItem {
  return command.description
    ? { value: command.name, label: command.name, description: command.description }
    : { value: command.name, label: command.name };
}

/**
 * Slash commands and provider skills: `/` at the start lists both, `$`
 * anywhere lists the skills. A skill completes to `$name`, which the server
 * turns into the provider's own invocation (as upstream's web composer does).
 * pi-tui's combined provider would also offer `@` and Tab file-path
 * completion, which t3code prompts don't use.
 */
export class SlashCommandProvider extends CombinedAutocompleteProvider {
  readonly triggerCharacters = ["$"];
  private skills: readonly CompletableSkill[] = [];
  private goalSupported = false;

  constructor() {
    super([...SLASH_COMMANDS], process.cwd(), null);
  }

  setSkills(skills: readonly CompletableSkill[]): void {
    this.skills = skills;
  }

  /** Offer `/goal` only where the provider runs it natively. */
  setGoalSupported(supported: boolean): void {
    this.goalSupported = supported;
  }

  override async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    _options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
    const skillPrefix = SKILL_PREFIX.exec(before)?.[1];
    if (skillPrefix !== undefined) {
      const query = skillPrefix.slice(1);
      const items = fuzzyFilter([...this.skills], query, (skill) => skill.name).map(skillItem);
      return items.length > 0 ? { items, prefix: skillPrefix } : null;
    }
    if (cursorLine !== 0 || !before.startsWith("/") || before.includes(" ")) return null;
    const entries = [
      ...SLASH_COMMANDS.map((command) => ({ key: command.name, item: commandItem(command) })),
      ...(this.goalSupported ? [{ key: GOAL_COMMAND.name, item: commandItem(GOAL_COMMAND) }] : []),
      ...this.skills.map((skill) => ({ key: skill.name, item: skillItem(skill) })),
    ];
    const items = fuzzyFilter(entries, before.slice(1), (entry) => entry.key).map(
      (entry) => entry.item,
    );
    return items.length > 0 ? { items, prefix: before } : null;
  }

  override applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    if (!item.value.startsWith("$")) {
      return super.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    }
    const line = lines[cursorLine] ?? "";
    const before = line.slice(0, cursorCol - prefix.length);
    // One space after the mention, without doubling one already there.
    const after = line.slice(cursorCol).replace(/^ /, "");
    const next = [...lines];
    next[cursorLine] = `${before}${item.value} ${after}`;
    return { lines: next, cursorLine, cursorCol: before.length + item.value.length + 1 };
  }

  override shouldTriggerFileCompletion(): boolean {
    return false;
  }
}
