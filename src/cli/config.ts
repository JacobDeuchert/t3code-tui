import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { KeyId } from "@earendil-works/pi-tui";
import type { Favorite, ModelChoice, PromptCacheTtlLookup } from "../net/types.js";

export const CONFIG_DIR = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
  "t3code-tui",
);
export const TOKEN_PATH = join(CONFIG_DIR, "token");
export const CONFIG_PATH = join(CONFIG_DIR, "config.toml");
export const DEFAULT_SERVER = "http://localhost:3773";

/**
 * Where `/default-model` keeps its pick. State, not config: config.toml may be
 * a read-only file managed elsewhere (e.g. a Nix home-manager symlink).
 */
export const STATE_DIR = join(
  process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"),
  "t3code-tui",
);
export const DEFAULT_MODEL_STATE_PATH = join(STATE_DIR, "default-model.toml");

type DefaultModel = ModelChoice & { effort?: string };

/**
 * Optional `[defaultModel]`, the model new threads start with:
 *
 *   schema = 1
 *   [defaultModel]
 *   instance = "claudeAgent"
 *   model = "claude-opus-5"
 *   label = "Claude / Opus 5"   # optional
 *   effort = "high"             # optional, reasoning effort for new prompts
 *
 * Precedence for model selection: flags > `/default-model` pick > this >
 * first `[[favorites]]` entry > project default > server default.
 */
export function loadDefaultModel(): DefaultModel | undefined {
  const picked = loadPickedDefaultModel();
  if (picked) return picked;
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return undefined;
  }
  return parseDefaultModel(raw, CONFIG_PATH);
}

/** The `/default-model` pick; a missing or unreadable state file is no pick. */
function loadPickedDefaultModel(): DefaultModel | undefined {
  try {
    return defaultModelTable(parseToml(readFileSync(DEFAULT_MODEL_STATE_PATH, "utf8")));
  } catch {
    return undefined;
  }
}

function defaultModelTable(parsed: { defaultModel?: unknown }): DefaultModel | undefined {
  const entry = parsed.defaultModel as Record<string, unknown> | undefined;
  if (!entry || typeof entry !== "object") return undefined;
  const instanceId = typeof entry.instance === "string" ? entry.instance : undefined;
  const model = typeof entry.model === "string" ? entry.model : undefined;
  if (!instanceId || !model) return undefined;
  const label = typeof entry.label === "string" ? entry.label : `${instanceId} / ${model}`;
  const effort = typeof entry.effort === "string" ? entry.effort : undefined;
  return { instanceId, model, label, ...(effort ? { effort } : {}) };
}

/** Exported for tests; `loadDefaultModel` is the caller-facing entry point. */
export function parseDefaultModel(raw: string, source = CONFIG_PATH): DefaultModel | undefined {
  let parsed: { defaultModel?: unknown };
  try {
    parsed = parseToml(raw) as { defaultModel?: unknown };
  } catch (err) {
    throw new Error(`invalid config at ${source}: ${err instanceof Error ? err.message : err}`);
  }
  const configured = defaultModelTable(parsed);
  if (configured) return configured;
  const first = parseFavorites(raw, source)[0];
  if (!first) return undefined;
  return {
    instanceId: first.instanceId,
    model: first.model,
    label: first.label ?? `${first.instanceId} / ${first.model}`,
    ...(first.effort ? { effort: first.effort } : {}),
  };
}

/** Save a `/default-model` pick; it outranks config.toml's default from then on. */
export function saveDefaultModel(entry: DefaultModel): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(DEFAULT_MODEL_STATE_PATH, formatDefaultModel(entry));
}

/** Exported for tests; `saveDefaultModel` is the caller-facing entry point. */
export function formatDefaultModel(entry: DefaultModel): string {
  return [
    "# Written by t3t /default-model; outranks [defaultModel] in config.toml.",
    "[defaultModel]",
    `instance = ${JSON.stringify(entry.instanceId)}`,
    `model = ${JSON.stringify(entry.model)}`,
    `label = ${JSON.stringify(entry.label)}`,
    ...(entry.effort ? [`effort = ${JSON.stringify(entry.effort)}`] : []),
    "",
  ].join("\n");
}

/**
 * Optional `[[favorites]]`, the combos `/model` offers, in picker order:
 *
 *   [[favorites]]
 *   instance = "claudeAgent"
 *   model = "claude-opus-5"
 *   effort = "high"             # optional; else the current effort if the model has it
 *   label = "Opus high"         # optional; else the server's provider / model names
 */
export function loadFavorites(): Favorite[] {
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return [];
  }
  return parseFavorites(raw, CONFIG_PATH);
}

/** Exported for tests; `loadFavorites` is the caller-facing entry point. */
export function parseFavorites(raw: string, source = CONFIG_PATH): Favorite[] {
  let parsed: { favorites?: unknown };
  try {
    parsed = parseToml(raw) as { favorites?: unknown };
  } catch (err) {
    throw new Error(`invalid config at ${source}: ${err instanceof Error ? err.message : err}`);
  }
  const entries = parsed.favorites;
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) {
    throw new Error(`invalid favorites in ${source}: expected [[favorites]] tables`);
  }
  return entries.map((entry: Record<string, unknown>, index) => {
    const where = `favorites[${index}] in ${source}`;
    if (typeof entry.instance !== "string" || entry.instance === "") {
      throw new Error(`invalid ${where}: "instance" must be a non-empty string`);
    }
    if (typeof entry.model !== "string" || entry.model === "") {
      throw new Error(`invalid ${where}: "model" must be a non-empty string`);
    }
    for (const key of ["effort", "label"] as const) {
      if (entry[key] !== undefined && typeof entry[key] !== "string") {
        throw new Error(`invalid ${where}: "${key}" must be a string`);
      }
    }
    return {
      instanceId: entry.instance,
      model: entry.model,
      ...(typeof entry.effort === "string" ? { effort: entry.effort } : {}),
      ...(typeof entry.label === "string" ? { label: entry.label } : {}),
    };
  });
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

/**
 * Optional `[promptCache]` lifetimes for providers that don't report one
 * (Claude does; Codex and others don't):
 *
 *   [promptCache]
 *   "gpt-5.5" = "10m"        # model slug
 *   codex-work = "5m"        # provider instance id
 *   codex = 300              # driver kind; plain numbers are seconds
 *
 * Most specific wins: model, then instance, then driver. Unconfigured
 * providers show no cache countdown.
 */
export function loadPromptCacheTtls(): PromptCacheTtlLookup {
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return () => undefined;
  }
  return parsePromptCacheTtls(raw, CONFIG_PATH);
}

const DURATION_UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };

/** Exported for tests; `loadPromptCacheTtls` is the caller-facing entry point. */
export function parsePromptCacheTtls(raw: string, source = CONFIG_PATH): PromptCacheTtlLookup {
  let parsed: { promptCache?: unknown };
  try {
    parsed = parseToml(raw) as { promptCache?: unknown };
  } catch (err) {
    throw new Error(`invalid config at ${source}: ${err instanceof Error ? err.message : err}`);
  }
  const table = parsed.promptCache;
  if (table === undefined) return () => undefined;
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    throw new Error(`invalid [promptCache] in ${source}: expected a table`);
  }
  const ttls = new Map<string, number>();
  for (const [key, value] of Object.entries(table)) {
    const match = typeof value === "string" ? /^(\d+)([smh])$/.exec(value.trim()) : null;
    const ms =
      typeof value === "number" && Number.isInteger(value) && value > 0
        ? value * 1000
        : match
          ? Number(match[1]) * DURATION_UNIT_MS[match[2]!]!
          : 0;
    if (ms <= 0) {
      throw new Error(
        `invalid [promptCache] entry "${key}" in ${source}: expected a duration like "5m", "1h" or seconds`,
      );
    }
    ttls.set(key, ms);
  }
  return ({ model, instanceId, driver }) =>
    (model !== undefined ? ttls.get(model) : undefined) ?? ttls.get(instanceId) ?? ttls.get(driver);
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
