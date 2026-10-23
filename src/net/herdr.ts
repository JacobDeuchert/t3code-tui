import { connect as connectSocket } from "node:net";

/**
 * Minimal client for herdr's local socket API: a newline-delimited JSON
 * `{id, method, params}` request, a `{id, result}` / `{id, error}` reply.
 *
 * The server reads exactly one request line per connection (its
 * `read_initial_request_line`) and only keeps the socket open for streaming
 * methods, so every call here opens and closes its own connection.
 *
 * Plain TS on purpose — this sits next to the Effect-based t3code session but
 * shares nothing with it. When the process is not running inside herdr
 * (`HERDR_SOCKET_PATH` unset) every call is a no-op, so callers never branch.
 */

const REQUEST_TIMEOUT_MS = 5000;

export interface HerdrPanelRequest {
  pluginId: string;
  entrypoint: string;
  /** Manifest placement wins when omitted; "popup" = session-modal float. */
  placement?: "overlay" | "popup" | "split" | "tab" | "zoomed";
  /** Cells (number) or percentage of the terminal area (e.g. "90%"). */
  width?: number | string;
  height?: number | string;
  cwd?: string;
  env?: Record<string, string>;
}

export class HerdrClient {
  private socketPath: string | undefined;
  private nextId = 1;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.socketPath = env.HERDR_SOCKET_PATH;
  }

  /** False when not running under herdr; callers can skip UI affordances. */
  get available(): boolean {
    return this.socketPath !== undefined;
  }

  /**
   * Open a plugin pane. With `placement: "popup"` herdr shows a session-modal
   * terminal float that owns all input (including Escape) and closes when the
   * command exits — the lazygit/nvim case.
   */
  async openPanel(request: HerdrPanelRequest): Promise<void> {
    await this.call("plugin.pane.open", {
      plugin_id: request.pluginId,
      entrypoint: request.entrypoint,
      ...(request.placement ? { placement: request.placement } : {}),
      ...(request.width !== undefined ? { width: request.width } : {}),
      ...(request.height !== undefined ? { height: request.height } : {}),
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.env ? { env: request.env } : {}),
      focus: true,
    });
  }

  /** Send one request and resolve with its `result`; no-op outside herdr. */
  call(method: string, params: unknown): Promise<unknown> {
    const path = this.socketPath;
    if (!path) return Promise.resolve(undefined);
    const id = `t3t_${this.nextId++}`;

    return new Promise((resolve, reject) => {
      const socket = connectSocket(path);
      socket.setEncoding("utf8");
      let buffer = "";
      let settled = false;

      const finish = (err: Error | undefined, result?: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(result);
      };

      const timer = setTimeout(
        () => finish(new Error(`herdr ${method} timed out`)),
        REQUEST_TIMEOUT_MS,
      );

      socket.once("connect", () => {
        socket.write(`${JSON.stringify({ id, method, params })}\n`);
      });

      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline).trim();
        if (line.length === 0) return;

        let message: { result?: unknown; error?: { code?: string; message?: string } };
        try {
          message = JSON.parse(line);
        } catch {
          finish(new Error(`herdr ${method}: malformed response`));
          return;
        }
        if (message.error) {
          const { code, message: text } = message.error;
          finish(new Error(text ? `${code ?? "error"}: ${text}` : (code ?? "herdr error")));
        } else {
          finish(undefined, message.result);
        }
      });

      socket.on("error", (err) => finish(err));
      socket.on("close", () => finish(new Error(`herdr ${method}: connection closed early`)));
    });
  }
}
