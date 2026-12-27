import { detectCapabilities, setCapabilities, type TerminalCapabilities } from "@earendil-works/pi-tui";

/**
 * pi-tui only emits OSC 8 hyperlinks for terminals it recognizes, and falls
 * back to `text (url)` otherwise. herdr panes (`TERM_PROGRAM=herdr`) render
 * OSC 8 links and open them on Ctrl-click, even when wrapped, but pi-tui
 * doesn't know herdr, so links in tables came out as long wrapped URLs.
 *
 * herdr also draws Kitty graphics, given `experimental.kitty_graphics` in its
 * config and a capable outer terminal. `T3T_IMAGES=0` turns images off.
 */
export function capabilitiesFor(
  env: NodeJS.ProcessEnv,
  detected: TerminalCapabilities,
): TerminalCapabilities {
  const herdr = env.TERM_PROGRAM?.toLowerCase() === "herdr";
  const capabilities: TerminalCapabilities = herdr ? { ...detected, images: "kitty", hyperlinks: true } : detected;
  return env.T3T_IMAGES === "0" ? { ...capabilities, images: null } : capabilities;
}

export function applyTerminalCapabilities(env: NodeJS.ProcessEnv = process.env): void {
  setCapabilities(capabilitiesFor(env, detectCapabilities()));
}
