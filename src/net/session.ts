import type { ConnectOptions, NetEvents, Session } from "./types.js";

export function connect(
  _opts: ConnectOptions,
  _events: NetEvents,
): Promise<Session> {
  throw new Error("net layer not implemented yet — use --demo");
}
