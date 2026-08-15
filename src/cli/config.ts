import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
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
 *
 * Precedence for model selection: flags > this > project default > server default.
 */
export function loadDefaultModel(): ModelChoice | undefined {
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
    return { instanceId, model, label };
  } catch (err) {
    throw new Error(`invalid config at ${CONFIG_PATH}: ${err instanceof Error ? err.message : err}`);
  }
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
