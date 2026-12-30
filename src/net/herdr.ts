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

/** herdr's `PaneAgentState`; it derives `done` itself (idle after unseen work). */
export type HerdrAgentState = "idle" | "working" | "blocked" | "unknown";

/** Label shown in herdr's sidebar; free-form, herdr's detection enum is not involved. */
const AGENT_LABEL = "t3code";
/** Report source: herdr orders reports per source by `seq`. */
const REPORT_SOURCE = "t3code-tui";
/**
 * Pane token while a draft (no thread yet) has a prompt worth keeping. The
 * herdr fork shows such a draft as a sidebar row; a draft without it is
 * closed when the next thread is opened (workflow-hub D41 amd 2026-11-27).
 */
const DRAFT_PROMPT_TOKEN = "draft_prompt";
/**
 * Pane token asking the herdr fork's client to focus the topmost inbox thread.
 * Each new value is one request; it expires so a client attaching later
 * doesn't act on an old one.
 */
const FOCUS_NEXT_TOKEN = "focus_next";
const FOCUS_NEXT_TTL_MS = 3000;

export class HerdrClient {
  private socketPath: string | undefined;
  private paneId: string | undefined;
  private workspaceId: string | undefined;
  private nextId = 1;
  private lastSeq = 0;
  private lastReport: string | undefined;
  private draftPrompt = false;
  /** Reports are chained so herdr sees them in order; failures never break the chain. */
  private reportChain: Promise<unknown> = Promise.resolve();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.socketPath = env.HERDR_SOCKET_PATH;
    this.paneId = env.HERDR_PANE_ID;
    this.workspaceId = env.HERDR_WORKSPACE_ID;
  }

  /** True when a command can open in a new pane of this workspace. */
  get canRunInWorkspace(): boolean {
    return this.socketPath !== undefined && this.workspaceId !== undefined;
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
      ...(request.placement === "split" ? { target_pane_id: this.paneId, direction: "right" } : {}),
      ...(request.placement ? { placement: request.placement } : {}),
      ...(request.width !== undefined ? { width: request.width } : {}),
      ...(request.height !== undefined ? { height: request.height } : {}),
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.env ? { env: request.env } : {}),
      focus: true,
    });
  }

  /**
   * Run `command` (one shell line) in a new pane split off the focused pane of
   * this pane's workspace. herdr-fork `pane.run_command`: the pane's process is
   * the command itself, no shell echo; on a non-zero exit it waits for Enter.
   */
  async runCommandInWorkspace(command: string): Promise<void> {
    if (!this.workspaceId) throw new Error("not running inside a herdr workspace");
    await this.call("pane.run_command", {
      command,
      workspace_id: this.workspaceId,
      focus: true,
    });
  }

  /**
   * Report this pane's agent state for herdr's sidebar/notifications.
   * `resumeArgv` lets herdr restart the TUI on this thread after a herdr restart.
   * Duplicate reports are skipped; errors are swallowed (status is best-effort).
   */
  reportAgent(state: HerdrAgentState, resumeArgv?: string[]): Promise<void> {
    const paneId = this.paneId;
    if (!this.socketPath || !paneId) return Promise.resolve();
    const key = JSON.stringify([state, resumeArgv]);
    if (key === this.lastReport) return Promise.resolve();
    this.lastReport = key;
    return this.enqueue("pane.report_agent", {
      pane_id: paneId,
      source: REPORT_SOURCE,
      agent: AGENT_LABEL,
      state,
      seq: this.nextSeq(),
      ...(resumeArgv ? { resume_argv: resumeArgv } : {}),
    });
  }

  /** Mark (or unmark) this pane as a draft with a prompt typed; repeats are skipped. */
  reportDraftPrompt(typed: boolean): Promise<void> {
    const paneId = this.paneId;
    if (!this.socketPath || !paneId || typed === this.draftPrompt) return Promise.resolve();
    this.draftPrompt = typed;
    return this.enqueue("pane.report_metadata", {
      pane_id: paneId,
      source: REPORT_SOURCE,
      tokens: { [DRAFT_PROMPT_TOKEN]: typed ? "1" : null },
      seq: this.nextSeq(),
    });
  }

  /** False when not running in a herdr pane: there is no other thread to go to. */
  get canFocusNextThread(): boolean {
    return this.socketPath !== undefined && this.paneId !== undefined;
  }

  /**
   * Ask herdr to focus the topmost inbox thread other than this pane's. Herdr
   * owns the inbox order, so it picks; without a candidate nothing moves.
   */
  focusNextThread(): Promise<void> {
    if (!this.canFocusNextThread) return Promise.resolve();
    const seq = this.nextSeq();
    return this.enqueue("pane.report_metadata", {
      pane_id: this.paneId,
      source: REPORT_SOURCE,
      tokens: { [FOCUS_NEXT_TOKEN]: String(seq) },
      ttl_ms: FOCUS_NEXT_TTL_MS,
      seq,
    });
  }

  /** Hand the pane back to herdr's own detection (on quit). */
  releaseAgent(): Promise<void> {
    const paneId = this.paneId;
    if (!this.socketPath || !paneId || this.lastReport === undefined) return Promise.resolve();
    this.lastReport = undefined;
    return this.enqueue("pane.release_agent", {
      pane_id: paneId,
      source: REPORT_SOURCE,
      agent: AGENT_LABEL,
      seq: this.nextSeq(),
    });
  }

  /**
   * herdr keeps the last seq per source across our process lifetime (same pane,
   * `t3t` restarted), so seqs must grow with wall time, not just per process.
   * Microsecond-ish resolution stays well inside Number.MAX_SAFE_INTEGER.
   */
  private nextSeq(): number {
    this.lastSeq = Math.max(this.lastSeq + 1, Date.now() * 1000);
    return this.lastSeq;
  }

  private enqueue(method: string, params: unknown): Promise<void> {
    const next = this.reportChain.then(() => this.call(method, params)).then(
      () => undefined,
      () => undefined,
    );
    this.reportChain = next;
    return next;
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
