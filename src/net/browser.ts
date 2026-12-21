import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { BrowserTab } from "./types.js";
import type { HerdrClient } from "./herdr.js";

const page = `<!doctype html>
<meta charset="utf-8"><title>T3 browser</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#11141b;color:#ddd;font:14px system-ui;display:flex;flex-direction:column;height:100dvh}
header{display:flex;align-items:center;gap:14px;padding:6px 12px;background:#202630}
button{color:white;background:#34569b;border:0;border-radius:5px;padding:6px 12px;cursor:pointer}
button:disabled{opacity:.5}#status{flex:1}main{display:grid;place-items:center;flex:1;min-height:0;overflow:hidden}
#pointer{position:fixed;pointer-events:none;width:12px;height:12px;border:2px solid white;border-radius:50%;background:#3374ed;box-shadow:0 1px 5px #000;transform:translate(-50%,-50%)}
#pointer.click{background:#ff683b;width:20px;height:20px}
canvas{outline:none;display:block;max-height:100%;max-width:100%}
</style>
<header><span id="status">Connecting…</span><button disabled>Take control</button></header>
<main><canvas tabindex="0"></canvas><span hidden id="pointer"></span></main>
<script type="module" src="/src/ui/browserViewer.js"></script>`;

// Only serve these three browser modules, from dist or the tsx dev checkout.
async function moduleSource(path: string) {
  const dev = import.meta.url.endsWith(".ts");
  const url = new URL("../.." + (dev ? path.replace(/\.js$/, ".ts") : path), import.meta.url);
  const source = await readFile(url, "utf8");
  if (!dev) return source;
  const { stripTypeScriptTypes } = await import("node:module");
  return stripTypeScriptTypes(source);
}

export async function openBrowser(
  herdr: Pick<HerdrClient, "openPanel">,
  serverUrl: string,
  token: string,
  { threadId, tabId }: Pick<BrowserTab, "threadId" | "tabId">,
) {
  const files = new Map<string, string>();
  for (const path of [
    "/src/ui/browserViewer.js",
    "/vendor/t3code/client-runtime/serverBrowserStream.js",
    "/vendor/t3code/client-runtime/hubAccess.js",
  ]) files.set(path, await moduleSource(path));

  // The pane gets a single-use bootstrap secret, never the T3 bearer credential.
  const key = randomUUID();
  const base = new URL("/api/preview-stream", serverUrl);
  const wsBase = base.href.replace(/^http/, "ws");
  let origin: string;
  let claimed = false;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy",
      `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ${wsBase}/ws; frame-ancestors 'none'; base-uri 'none'`);
    if ("http://" + req.headers.host !== origin || claimed) return res.writeHead(403).end();
    if (req.method === "GET" && req.url === "/") {
      return res.writeHead(200, { "Content-Type": "text/html" }).end(page);
    }
    const source = files.get(req.url ?? "");
    if (req.method === "GET" && source) {
      return res.writeHead(200, { "Content-Type": "text/javascript" }).end(source);
    }
    if (req.method !== "POST" || req.url !== "/attach" ||
        req.headers.origin !== origin || req.headers["x-attach"] !== key) {
      return res.writeHead(403).end();
    }
    claimed = true;
    server.close();
    try {
      const response = await fetch(new URL("/api/auth/websocket-ticket/media", serverUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return res.writeHead(response.status).end();
      const { ticket } = await response.json() as { ticket?: unknown };
      if (typeof ticket !== "string" || !ticket) throw new Error("Missing media ticket");
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        threadId, tabId,
        access: { httpBase: base.href, wsBase, query: { wsTicket: ticket }, credentials: false },
      }));
    } catch {
      res.writeHead(502).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot start browser viewer");
  origin = `http://127.0.0.1:${address.port}`;
  const timeout = setTimeout(() => server.close(), 45_000);
  timeout.unref();
  server.unref();
  server.on("close", () => clearTimeout(timeout));
  try {
    await herdr.openPanel({
      pluginId: "local.link-router",
      entrypoint: "web",
      placement: "split",
      env: { LINK_URL: `${origin}/#${key}` },
    });
  } catch (error) {
    server.close();
    throw error;
  }
}
