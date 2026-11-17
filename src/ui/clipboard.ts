import { spawn } from "node:child_process";

/**
 * OSC 52 "set clipboard": the terminal copies the text itself, so it works
 * over SSH and through multiplexers that forward it.
 */
export function osc52(text: string): string {
  return `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;
}

/** Copy via this host's clipboard tool (Wayland, then X11); false when none worked. */
export async function copyWithClipboardTool(text: string): Promise<boolean> {
  const tools: [string, string[]][] = [];
  if (process.env.WAYLAND_DISPLAY) tools.push(["wl-copy", []]);
  if (process.env.DISPLAY) tools.push(["xclip", ["-selection", "clipboard"]]);
  for (const [cmd, args] of tools) {
    if (await pipeTo(cmd, args, text)) return true;
  }
  return false;
}

function pipeTo(cmd: string, args: string[], input: string): Promise<boolean> {
  return new Promise((resolve) => {
    // xclip and wl-copy fork a daemon that keeps serving the selection; don't wait on it.
    const child = spawn(cmd, args, { stdio: ["pipe", "ignore", "ignore"], timeout: 3000 });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
