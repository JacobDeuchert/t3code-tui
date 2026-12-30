import { GOAL_COMMAND, SLASH_COMMANDS } from "./commands.js";
import type { WelcomeInfo } from "./welcome.js";

const KEYS: ReadonlyArray<readonly [string, string]> = [
  ["Enter", "send"],
  ["Shift+Enter", "send, then go to the top inbox thread (in herdr; else new line)"],
  ["Ctrl+J", "new line"],
  ["Esc", "interrupt"],
  ["Tab / →", "take the suggested next prompt"],
  ["Alt+P", "attach to a browser tab"],
  ["Ctrl+S", "stash prompt"],
  ["Ctrl+C", "clear prompt (twice: quit)"],
  ["Ctrl+D", "quit (detach)"],
  ["↓", "subagents (on an empty prompt)"],
];

/** Key bindings and slash commands, shown by /help. */
export function helpInfo(): WelcomeInfo {
  return {
    title: "help",
    rows: [
      ...KEYS,
      ...SLASH_COMMANDS.map((command) => [`/${command.name}`, command.description] as const),
      ["/goal", `${GOAL_COMMAND.description} (Codex, Claude, OpenCode, Antigravity)`],
    ],
  };
}
