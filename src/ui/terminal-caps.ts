import { detectCapabilities, setCapabilities, type TerminalCapabilities } from "@earendil-works/pi-tui";

/**
 * pi-tui only emits OSC 8 hyperlinks for terminals it recognizes, and falls
 * back to `text (url)` otherwise. herdr panes (`TERM_PROGRAM=herdr`) render
 * OSC 8 links and open them on Ctrl-click, even when wrapped, but pi-tui
 * doesn't know herdr, so links in tables came out as long wrapped URLs.
 */
export function capabilitiesFor(
  env: NodeJS.ProcessEnv,
  detected: TerminalCapabilities,
): TerminalCapabilities {
  if (env.TERM_PROGRAM?.toLowerCase() === "herdr") return { ...detected, hyperlinks: true };
  return detected;
}

export function applyTerminalCapabilities(env: NodeJS.ProcessEnv = process.env): void {
  setCapabilities(capabilitiesFor(env, detectCapabilities()));
}
