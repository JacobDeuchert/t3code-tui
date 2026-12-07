import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { connect } from "../src/net/session.js";
import type { NetEvents } from "../src/net/types.js";

const events: NetEvents = {
  onState: (state, detail) => console.log("state:", state, detail ?? ""),
  onBackgroundWork: (summary) => console.log("background:", summary ?? "none"),
  onGoal: (goal, supported) => console.log("goal:", goal ?? "none", supported ? "(supported)" : ""),
  onSubagents: (rows) => console.log("subagents:", rows.length),
  onAssistantMessage: () => undefined,
  onReasoning: () => undefined,
  onUserMessage: () => undefined,
  onActivity: () => undefined,
  onTitle: () => undefined,
  onContextWindow: () => undefined,
  onPromptCache: () => undefined,
  onModel: (label, effort) =>
    console.log("model:", label, effort ? `effort ${effort.value} [${effort.choices.join(",")}]` : "no effort"),
  onPendingRequest: (request) => console.log("request:", request ? `${request.kind} ${request.requestId}` : "none"),
  onNote: (note) => console.log("note:", note),
  onError: (error) => console.log("error:", error),
  onSideChat: (event) => console.log("side:", event.type),
};

const token = (await readFile(path.join(homedir(), ".config/t3code-tui/token"), "utf8")).trim();
const timeout = setTimeout(() => {
  console.error("probe timed out");
  process.exit(1);
}, 9_000);
const session = await connect(
  {
    serverUrl: "http://localhost:3773",
    token,
    cwd: process.cwd(),
    continueThread: false,
    readOnly: true,
  },
  events,
);
console.log("connected; hasThread:", session.hasThread());
await session.close();
clearTimeout(timeout);
console.log("closed");
