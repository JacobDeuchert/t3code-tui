import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { BrowserTab } from "./types.js";

export function matchBrowserTab(tabs: readonly BrowserTab[], url: string) {
  const target = URL.parse(url);
  if (!target || !["http:", "https:"].includes(target.protocol)) return;
  const sameOrigin = tabs.filter((tab) => URL.parse(tab.url)?.origin === target.origin);
  if (sameOrigin.length === 1) return sameOrigin[0];
  const exact = sameOrigin.filter((tab) => new URL(tab.url).href === target.href);
  return exact.length === 1 ? exact[0] : undefined;
}

// local.link-router sends one URL followed by EOF. Only acknowledge after
// herdr has opened the viewer; otherwise the router uses its normal web pane.
export function listenForBrowserLinks(open: (tab: BrowserTab) => Promise<void>, env = process.env) {
  const { XDG_RUNTIME_DIR, HERDR_SOCKET_PATH, HERDR_PANE_ID } = env;
  if (!XDG_RUNTIME_DIR || !HERDR_SOCKET_PATH || !HERDR_PANE_ID) return;
  const key = createHash("sha256").update(`${HERDR_SOCKET_PATH}\0${HERDR_PANE_ID}`).digest("hex").slice(0, 32);
  const path = join(XDG_RUNTIME_DIR, `t3t-${key}.sock`);
  let tabs: readonly BrowserTab[] = [];
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let url = "";
    socket.on("error", () => socket.destroy());
    socket.setTimeout(6000, () => socket.destroy());
    socket.setEncoding("utf8").on("data", (chunk) => {
      url += chunk;
      if (url.length > 65536) socket.destroy();
    });
    socket.on("end", async () => {
      const tab = matchBrowserTab(tabs, url);
      if (!tab) return socket.end("0");
      try {
        await open(tab);
        socket.end("1");
      } catch {
        socket.end("0");
      }
    });
  });
  // Pane ids can be reused after a crash. The bridge is optional: never
  // prevent the TUI from starting if the runtime directory is unavailable.
  try {
    rmSync(path, { force: true });
    server.on("error", () => server.close());
    server.listen(path).unref();
  } catch {
    return;
  }
  const close = () => server.close();
  process.once("exit", close);
  server.once("close", () => process.off("exit", close));
  return { server, setTabs(next: readonly BrowserTab[]) { tabs = next; } };
}
