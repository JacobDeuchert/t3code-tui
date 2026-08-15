import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_DIR = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
  "t3code-tui",
);
export const TOKEN_PATH = join(CONFIG_DIR, "token");
export const DEFAULT_SERVER = "http://localhost:3773";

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
