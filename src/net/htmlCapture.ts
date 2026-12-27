import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, constants, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

/**
 * Turns the HTML an agent published with `html_render` into a PNG, using the
 * headless Chrome T3 Code installs for itself. A lean take on upstream's
 * apps/server/src/htmlRender/headlessChrome.ts.
 */

const VIEWPORT_HEIGHT = 800;
const MAX_CAPTURE_HEIGHT = 4_000;
const SCALE = 2;
const CAPTURE_TIMEOUT_MS = 20_000;
/** Bump when the capture itself changes, so cached images are taken again. */
const CACHE_VERSION = 1;
const PAGE_URL = "http://t3-page.localhost/page.html";

/**
 * Pages run scripts the agent wrote, so they must not reach this machine or
 * its network. Chrome gets no network at all; we fetch files for it, and only
 * from these public hosts.
 */
const ALLOWED_HOSTS = new Set([
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
  "esm.sh",
  "cdn.plot.ly",
  "d3js.org",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

export function isAllowedRequest(url: string): boolean {
  if (/^(?:data|blob|about):/.test(url)) return true;
  try {
    const { protocol, hostname, port } = new URL(url);
    return protocol === "https:" && port === "" && ALLOWED_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

const MAX_RESOURCE_BYTES = 20 * 1024 * 1024;

/** `Fetch.fulfillRequest` parameters for an allowed URL. Redirects go back to Chrome, which asks again. */
async function fetchResource(url: string): Promise<object> {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > MAX_RESOURCE_BYTES) throw new Error("resource too large");
  const responseHeaders = ["content-type", "access-control-allow-origin", "location"].flatMap((name) => {
    const value = response.headers.get(name);
    return value === null ? [] : [{ name, value }];
  });
  return { responseCode: response.status, responseHeaders, body: body.toString("base64") };
}

/** The page on the terminal's own background: T3 asks pages not to set one. */
const PAGE_STYLE = "html{background:transparent!important}";

async function findChrome(): Promise<string> {
  if (process.env.T3T_CHROME) return process.env.T3T_CHROME;
  const base = process.env.T3CODE_HOME ?? path.join(os.homedir(), ".local/share/t3code");
  const bases = [base, path.join(os.homedir(), ".t3")];
  for (const dir of bases) {
    const root = path.join(dir, "tools/chrome-headless-shell");
    const platforms = await readdir(root).catch(() => []);
    for (const platform of platforms) {
      const versions = await readdir(path.join(root, platform)).catch(() => []);
      versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) {
        const file = path.join(root, platform, version, "chrome-headless-shell");
        if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
      }
    }
  }
  throw new Error("no headless Chrome found (set T3T_CHROME)");
}

interface CdpMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: { requestId?: string; request?: { url: string } };
  result?: Record<string, unknown>;
  error?: { message: string };
}

async function capture(html: string, width: number): Promise<Buffer> {
  const executable = await findChrome();
  const profile = await mkdtemp(path.join(os.tmpdir(), "t3t-html-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--hide-scrollbars",
      "--mute-audio",
      "--block-new-web-contents",
      // A dead proxy, loopback included, cuts off what interception misses, such as WebSockets.
      "--proxy-server=socks5://127.0.0.1:1",
      "--proxy-bypass-list=<-loopback>",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--disable-features=WebAssemblyTrapHandler",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));

  let nextId = 0;
  let failure: Error | undefined;
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  let loaded!: () => void;
  const load = new Promise<void>((resolve) => (loaded = resolve));
  let abort!: (error: Error) => void;
  const aborted = new Promise<never>((_, reject) => (abort = reject));
  aborted.catch(() => {});
  const fail = (error: Error) => {
    failure ??= error;
    for (const waiter of pending.values()) waiter.reject(failure);
    pending.clear();
    abort(failure);
  };
  child.once("error", fail);
  child.once("exit", (code) =>
    fail(new Error(`headless Chrome exited (${code ?? "signal"}); T3T_CHROME can name another one`)),
  );
  input.on("error", fail);
  output.on("error", fail);

  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });

  const receive = (message: CdpMessage) => {
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result ?? {});
      return;
    }
    if (message.method === "Page.loadEventFired") loaded();
    if (message.method !== "Fetch.requestPaused") return;
    const requestId = message.params?.requestId;
    const url = message.params?.request?.url.split("#", 1)[0] ?? "";
    const deny = () => send("Fetch.failRequest", { requestId, errorReason: "AccessDenied" }, message.sessionId);
    const fulfill = (response: object) => send("Fetch.fulfillRequest", { requestId, ...response }, message.sessionId);
    const reply =
      url === PAGE_URL
        ? fulfill({
            responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
            body: Buffer.from(html, "utf8").toString("base64"),
          })
        : !isAllowedRequest(url)
          ? deny()
          : url.startsWith("https:")
            ? fetchResource(url).then(fulfill, deny)
            : send("Fetch.continueRequest", { requestId }, message.sessionId);
    // A request can be gone by the time it is answered.
    reply.catch(() => {});
  };

  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      chunks.push(chunk.subarray(start, end));
      const raw = Buffer.concat(chunks.splice(0)).toString("utf8");
      start = end + 1;
      try {
        receive(JSON.parse(raw) as CdpMessage);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (start < chunk.length) chunks.push(chunk.subarray(start));
  });

  const timer = setTimeout(() => fail(new Error("rendering the page took too long")), CAPTURE_TIMEOUT_MS);
  try {
    // Chrome's default context can stall request interception during navigation.
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    const page = (method: string, params?: object) => send(method, params, sessionId);
    await page("Page.enable");
    await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await page("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page("Page.addScriptToEvaluateOnNewDocument", {
      source: "delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;",
    });
    await page("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await page("Emulation.setDeviceMetricsOverride", {
      width,
      height: VIEWPORT_HEIGHT,
      deviceScaleFactor: SCALE,
      mobile: false,
    });
    await page("Page.navigate", { url: PAGE_URL });
    await Promise.race([load, aborted]);
    // Entry animations and web fonts settle; a still image shows their end state.
    const measured = (await page("Runtime.evaluate", {
      expression: `(async () => {
        const style = document.createElement("style");
        style.textContent = ${JSON.stringify(PAGE_STYLE)};
        document.head.append(style);
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]);
        await new Promise((r) => setTimeout(r, 700));
        const bottom = document.body ? document.body.getBoundingClientRect().bottom + scrollY + 8 : 0;
        return Math.max(1, Math.ceil(Math.max(bottom, document.body?.scrollHeight ?? 0)));
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: unknown } };
    const content = measured.result?.value;
    const height = Math.min(MAX_CAPTURE_HEIGHT, typeof content === "number" ? content : VIEWPORT_HEIGHT);
    const { data } = await page("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    if (typeof data !== "string") throw new Error("headless Chrome returned no image");
    return Buffer.from(data, "base64");
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
    if (child.pid !== undefined) await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** One browser at a time: replaying a thread can ask for many pages at once. */
let queue: Promise<unknown> = Promise.resolve();

/** PNG of a published page at `width` CSS pixels; `loadHtml` only runs when it is not cached. */
export async function captureHtmlRender(
  attachmentId: string,
  width: number,
  loadHtml: () => Promise<string>,
): Promise<Buffer> {
  // Published pages never change, so the attachment id is enough.
  const key = createHash("sha256").update(`${CACHE_VERSION}:${attachmentId}:${width}`).digest("hex");
  const dir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "t3t", "html-render");
  const file = path.join(dir, `${key}.png`);
  const cached = await readFile(file).catch(() => undefined);
  if (cached) return cached;
  const task = queue.then(async () => capture(await loadHtml(), width));
  queue = task.catch(() => {});
  const png = await task;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const partial = `${file}.${process.pid}`;
    await writeFile(partial, png, { mode: 0o600 });
    await rename(partial, file);
  } catch {
    // Only a cache.
  }
  return png;
}
