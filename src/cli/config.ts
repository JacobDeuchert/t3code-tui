import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { KeyId } from "@earendil-works/pi-tui";
import type { ModelChoice } from "../net/types.js";

export const CONFIG_DIR = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
  "t3code-tui",
);
export const TOKEN_PATH = join(CONFIG_DIR, "token");
export const CONFIG_PATH = join(CONFIG_DIR, "config.toml");
export const DEFAULT_SERVER = "http://localhost:3773";

/**
 * Optional config file, minimal prototype schema:
 *
 *   schema = 1
 *   [defaultModel]
 *   instance = "claudeAgent"
 *   model = "claude-opus-5"
 *   label = "Claude / Opus 5"   # optional
 *   effort = "high"             # optional, reasoning effort for new prompts
 *
 * Precedence for model selection: flags > this > project default > server default.
 */
export function loadDefaultModel(): (ModelChoice & { effort?: string }) | undefined {
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = parseToml(raw) as { defaultModel?: Record<string, unknown> };
    const entry = parsed.defaultModel;
    if (!entry) return undefined;
    const instanceId = typeof entry.instance === "string" ? entry.instance : undefined;
    const model = typeof entry.model === "string" ? entry.model : undefined;
    if (!instanceId || !model) return undefined;
    const label = typeof entry.label === "string" ? entry.label : `${instanceId} / ${model}`;
    const effort = typeof entry.effort === "string" ? entry.effort : undefined;
    return { instanceId, model, label, ...(effort ? { effort } : {}) };
  } catch (err) {
    throw new Error(`invalid config at ${CONFIG_PATH}: ${err instanceof Error ? err.message : err}`);
  }
}

/** A key that opens a herdr plugin pane while the TUI keeps running. */
export interface PanelBinding {
  /** pi-tui key string, e.g. "ctrl+g" — see `matchesKey`. */
  key: KeyId;
  pluginId: string;
  entrypoint: string;
  placement?: "overlay" | "popup" | "split" | "tab" | "zoomed";
  width?: number | string;
  height?: number | string;
  /** Shown in the note line when the panel opens. */
  label: string;
}

const PLACEMENTS = new Set(["overlay", "popup", "split", "tab", "zoomed"]);

const MODIFIERS = new Set(["ctrl", "shift", "alt", "super"]);
const SPECIAL_KEYS = new Set([
  "escape", "esc", "enter", "return", "tab", "space", "backspace", "delete", "insert",
  "clear", "home", "end", "pageUp", "pageDown", "up", "down", "left", "right",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
]);

/**
 * pi-tui's `KeyId` is a compile-time union, so config strings need a runtime
 * check — a typo must fail loudly instead of binding a key that never fires.
 * At least one modifier is required: unmodified keys belong to the prompt.
 */
function parseKeyId(value: string): KeyId | undefined {
  const parts = value.split("+");
  const base = parts.pop();
  if (!base || parts.length === 0) return undefined;
  if (!parts.every((part) => MODIFIERS.has(part))) return undefined;
  const isBase = base.length === 1 ? /[a-z0-9`\-=[\]\\;',./!@#$%^&*()_+|~{}:<>?]/.test(base)
    : SPECIAL_KEYS.has(base);
  return isBase ? (value as KeyId) : undefined;
}

/**
 * Optional `[[panels]]` entries:
 *
 *   [[panels]]
 *   key = "ctrl+g"
 *   plugin = "local.t3t-panels"
 *   entrypoint = "lazygit"
 *   placement = "popup"      # optional, manifest default otherwise
 *   width = "90%"            # optional, cells or percentage
 *   height = "90%"
 *   label = "lazygit"        # optional
 *
 * Silently empty when not configured; invalid entries throw so a typo in the
 * config is visible instead of a key that quietly does nothing.
 */
export function loadPanelBindings(): PanelBinding[] {
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return [];
  }
  return parsePanelBindings(raw, CONFIG_PATH);
}

/** Exported for tests; `loadPanelBindings` is the caller-facing entry point. */
export function parsePanelBindings(raw: string, source = CONFIG_PATH): PanelBinding[] {
  let parsed: { panels?: unknown };
  try {
    parsed = parseToml(raw) as { panels?: unknown };
  } catch (err) {
    throw new Error(`invalid config at ${source}: ${err instanceof Error ? err.message : err}`);
  }
  if (!Array.isArray(parsed.panels)) return [];

  return parsed.panels.map((entry, index) => {
    const fail = (msg: string): never => {
      throw new Error(`invalid [[panels]] entry #${index + 1} in ${source}: ${msg}`);
    };
    if (typeof entry !== "object" || entry === null) return fail("expected a table");
    const row = entry as Record<string, unknown>;
    if (typeof row.key !== "string") fail("`key` must be a string");
    const key =
      parseKeyId(row.key as string) ??
      fail(`\`key\` "${String(row.key)}" is not a modifier chord like "ctrl+g" or "alt+f1"`);
    const pluginId = typeof row.plugin === "string" ? row.plugin : fail("`plugin` must be a string");
    const entrypoint =
      typeof row.entrypoint === "string" ? row.entrypoint : fail("`entrypoint` must be a string");
    let placement: NonNullable<PanelBinding["placement"]> | undefined;
    if (row.placement !== undefined) {
      if (typeof row.placement !== "string" || !PLACEMENTS.has(row.placement)) {
        fail(`\`placement\` must be one of ${[...PLACEMENTS].join(", ")}`);
      }
      placement = row.placement as NonNullable<PanelBinding["placement"]>;
    }
    const size = (value: unknown): number | string | undefined =>
      typeof value === "number" || typeof value === "string" ? value : undefined;
    const width = size(row.width);
    const height = size(row.height);
    return {
      key,
      pluginId,
      entrypoint,
      ...(placement ? { placement } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      label: typeof row.label === "string" ? row.label : entrypoint,
    } satisfies PanelBinding;
  });
}

export function resolveServerUrl(flag?: string): string {
  return flag ?? process.env.T3T_SERVER ?? DEFAULT_SERVER;
}

export function loadToken(): string {
  try {
    const token = readFileSync(TOKEN_PATH, "utf8").trim();
    if (token.length > 0) return token;
  } catch {
    // fall through to the error below
  }
  throw new Error(
    `no credential found at ${TOKEN_PATH}\n` +
      `run:  mkdir -p ${CONFIG_DIR} && t3 auth session issue --token-only > ${TOKEN_PATH} && chmod 600 ${TOKEN_PATH}\n` +
      `note: if your server runs with --base-dir, pass the same --base-dir to \`t3 auth session issue\` — ` +
      `the CLI defaults to ~/.t3 and tokens are signed per data dir`,
  );
}
