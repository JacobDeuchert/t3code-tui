import type { PermissionMode } from "../net/types.js";

export interface PermissionOption {
  mode: PermissionMode;
  label: string;
  description: string;
  /** Short names `/permission <alias>` accepts besides the mode id. */
  aliases: readonly string[];
}

/** Least to most autonomy, matching upstream's runtime-mode ranking. */
export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  {
    mode: "approval-required",
    label: "Ask",
    description: "approve every edit and command",
    aliases: ["ask", "approval", "default"],
  },
  {
    mode: "auto-accept-edits",
    label: "Accept edits",
    description: "edits apply, commands still ask",
    aliases: ["edits", "accept-edits", "acceptedits"],
  },
  {
    mode: "auto",
    label: "Auto",
    description: "the provider decides what needs approval",
    aliases: [],
  },
  {
    mode: "full-access",
    label: "Full access",
    description: "never ask (bypass permissions)",
    aliases: ["full", "yolo", "bypass"],
  },
];

export function permissionLabel(mode: PermissionMode): string {
  return PERMISSION_OPTIONS.find((option) => option.mode === mode)?.label ?? mode;
}

/** The mode `/permission <arg>` names, by id, label or alias; undefined if none. */
export function parsePermissionMode(arg: string): PermissionMode | undefined {
  const key = arg.trim().toLowerCase().replace(/\s+/g, "-");
  return PERMISSION_OPTIONS.find(
    (option) =>
      option.mode === key ||
      option.label.toLowerCase().replace(/\s+/g, "-") === key ||
      option.aliases.includes(key),
  )?.mode;
}
