import { App } from "../ui/app.js";
import { helpInfo } from "../ui/help.js";
import type { SideChatEvent, SubagentInfo } from "../net/types.js";
import { matchEffort } from "../net/logic.js";

const REPLY = `# Demo response

This is a **streamed assistant reply** rendered entirely by the local TUI.

## Example change

\`\`\`typescript
export function greet(name: string): string {
  return \`Hello, \${name}!\`;
}
\`\`\`

- Markdown arrives a few characters at a time.
- Activity lines can appear between assistant deltas.
- Press **Esc** while this is streaming to interrupt the turn.
`;

const DEMO_COMMANDS = ["git status", "ls src", "rg TODO src", "pnpm typecheck", "pnpm test"];

const CHUNK_SIZE = 5;
const DELAYS_MS = [30, 45, 60, 80] as const;
const DEMO_ROWS: [string, string][] = [["server", "none — replies are canned"]];
const DEMO_HINTS = [
  'try prompts with "approve", "secret", "question" or "agent"',
];

export function runDemo(): void {
  let timer: NodeJS.Timeout | undefined;
  let nextMessageId = 1;

  const stopStreaming = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const DEMO_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
  let effortIndex = 2;
  let resumeAfterApproval: (() => void) | undefined;
  let subagents: SubagentInfo[] = [];
  let viewing: SubagentInfo | undefined;
  /** Main transcript lines to replay when coming back from a subagent view. */
  const mainLog: Array<() => void> = [];
  const spawnSubagents = (): void => {
    const now = Date.now();
    subagents = [
      { threadId: "demo-sub-1", title: "Explore the export dialog", status: "running", progress: "Reading src/export.ts", startedAt: now, completedAt: undefined, canMessage: false },
      { threadId: "demo-sub-2", title: "Review the diff (delegate_task)", status: "running", progress: undefined, startedAt: now, completedAt: undefined, canMessage: true, model: "codex / gpt-5.5", effort: "high" },
    ];
    app.setSubagents(subagents);
    setTimeout(() => {
      subagents = subagents.map((row, i) => (i === 1 ? { ...row, status: "done", completedAt: Date.now() } : row));
      app.setSubagents(subagents);
    }, 4000);
    setTimeout(() => {
      subagents = subagents.map((row) => (row.status === "running" ? { ...row, status: "done", completedAt: Date.now() } : row));
      app.setSubagents(subagents);
    }, 9000);
  };
  let sideTimer: NodeJS.Timeout | undefined;
  const sideLog: SideChatEvent[] = [];
  const emitSide = (event: SideChatEvent): void => {
    sideLog.push(event);
    app.sideChatEvent(event);
    if (event.type === "state") {
      app.setSideStatus({ title: "Side chat", model: "demo", state: event.runningSince ? "running" : "ready" }, 0, 0);
    }
  };
  const stopSide = (): void => {
    if (sideTimer) clearInterval(sideTimer);
    sideTimer = undefined;
    emitSide({ type: "state", runningSince: undefined });
  };
  /** Fake side chat turn: one lookup, then a streamed answer long enough to scroll. */
  const sideReply = (question: string): void => {
    if (sideTimer) stopSide();
    const messageId = `side-${nextMessageId++}`;
    sideLog.push({ type: "user", messageId: `${messageId}-prompt`, text: question });
    emitSide({ type: "state", runningSince: new Date().toISOString() });
    emitSide({ type: "activity", key: `${messageId}-grep`, line: "Grep · exportDialog", tone: "tool" });
    const answer = [
      `(demo side chat) About “${question}”: the main thread keeps working underneath while this answers.`,
      "",
      ...Array.from({ length: 12 }, (_, i) => `${i + 1}. A line of the side answer, so Ctrl+↑/↓ have something to scroll.`),
    ].join("\n");
    let offset = 0;
    sideTimer = setInterval(() => {
      offset = Math.min(answer.length, offset + 24);
      emitSide({ type: "assistant", messageId, text: answer.slice(0, offset) });
      if (offset >= answer.length) stopSide();
    }, 40);
  };
  const app = new App({
    sideChat: {
      onSubmit: (text) => sideReply(text),
      onInterrupt: () => stopSide(),
      onClose: () => undefined,
      onApprovalDecision: () => undefined,
      onQuestionAnswer: () => undefined,
      onQuestionDismiss: () => undefined,
    },
    onViewThread: (row) => {
      viewing = row;
      app.resetTranscript(row);
      if (row === undefined) {
        for (const replay of mainLog) replay();
        return;
      }
      const threadId = row.threadId;
      app.addUserMessage(`(prompt from the main agent) ${row.title}`);
      app.upsertActivity(`${threadId}-read`, "Read · src/export.ts");
      app.upsertActivity(`${threadId}-grep`, "Grep · exportDialog");
      app.assistantMessage(`${threadId}-reply`, "The export dialog lives in `src/export.ts`; nothing else imports it.", false);
    },
    onSecretAnswer: (_requestId, answer) => {
      app.setPendingRequest(undefined);
      app.setState("ready");
      app.addNote(answer.type === "save" ? `demo: got ${Object.keys(answer.values).length} value(s), not shown` : "demo: secret declined");
    },
    onQuestionAnswer: (_requestId, answers) => {
      app.setPendingRequest(undefined);
      app.setState("ready");
      app.addNote(`demo: answers ${JSON.stringify(answers)}`);
    },
    onQuestionDismiss: () => {
      app.setPendingRequest(undefined);
      app.setState("ready");
    },
    onApprovalDecision: (_requestId, decision) => {
      app.setPendingRequest(undefined);
      const resume = resumeAfterApproval;
      resumeAfterApproval = undefined;
      if (decision === "decline" || decision === "cancel") {
        app.setState("ready");
        app.addNote("command denied — the agent stops here");
        return;
      }
      app.setState("running");
      resume?.();
    },
    onSubmit: (text) => {
      if (viewing) {
        app.addUserMessage(text);
        app.assistantMessage(`${viewing.threadId}-${nextMessageId++}`, "(demo subagent) Noted — on it.", false);
        return;
      }
      stopStreaming();
      app.addUserMessage(text);
      mainLog.push(() => app.addUserMessage(text));
      app.setState("running");
      if (/agent/i.test(text)) spawnSubagents();

      const messageId = `demo-${nextMessageId++}`;
      let offset = 0;
      let delayIndex = 0;
      let editShown = false;
      let testShown = false;

      const streamNext = (): void => {
        const end = Math.min(offset + CHUNK_SIZE, REPLY.length);
        app.assistantMessage(messageId, REPLY.slice(offset, end), true);
        offset = end;

        if (!editShown && offset >= REPLY.length / 3) {
          editShown = true;
          app.upsertActivity("demo-edit", "Edit src/foo.ts");
        }
        if (!testShown && offset >= (REPLY.length * 2) / 3) {
          testShown = true;
          app.upsertActivity("demo-bash", "Bash pnpm test");
        }

        if (offset >= REPLY.length) {
          timer = undefined;
          app.assistantMessage(messageId, REPLY, false);
          app.setState("ready");
          return;
        }

        const delay = DELAYS_MS[delayIndex % DELAYS_MS.length];
        delayIndex += 1;
        timer = setTimeout(streamNext, delay);
      };

      // A burst of shell calls first, folded into one "Bash ×n" line.
      const turn = messageId;
      let call = 0;
      const bashNext = (): void => {
        if (call > 0) {
          const command = DEMO_COMMANDS[call - 1]!;
          app.upsertActivity(`${turn}-bash-${call}`, `Bash · ${command}`, "tool", undefined, {
            label: "Bash",
            suffix: ` · ${command}`,
            failed: false,
            running: false,
          });
        }
        if (call >= DEMO_COMMANDS.length) {
          timer = setTimeout(streamNext, 200);
          return;
        }
        call += 1;
        const command = DEMO_COMMANDS[call - 1]!;
        app.setThinking(`${turn}-think-${call}`, `Next I want to run \`${command}\` to see what it reports before touching anything.`);
        app.upsertActivity(`${turn}-bash-${call}`, `Bash · ${command} …`, "tool", undefined, {
          label: "Bash",
          suffix: ` · ${command} …`,
          failed: false,
          running: true,
        });
        timer = setTimeout(bashNext, 250);
      };
      // "secret" in the prompt: a request_secret card, mid-run like a real agent's.
      if (/secret/i.test(text)) {
        app.setPendingRequest({
          kind: "secret",
          requestId: `${turn}-secret`,
          title: "npm access token",
          reason: "npm is not logged in on this machine; needed to publish 3.2.0.",
          url: "https://www.npmjs.com/settings/~/tokens",
          privacy: "Kept out of chat, in a private file this agent's commands can read for 24 hours",
          inputs: /login/i.test(text)
            ? [
                { key: "user", label: "Email", placeholder: "you@example.com", secret: false },
                { key: "pass", label: "Password", placeholder: "", secret: true },
              ]
            : [{ key: "", label: "npm access token", placeholder: "npm_...", secret: true }],
        });
        return;
      }
      // "question" in the prompt: AskUserQuestion-style questions.
      if (/question/i.test(text)) {
        app.setState("blocked");
        app.setPendingRequest({
          kind: "question",
          requestId: `${turn}-question`,
          dismissible: false,
          questions: [
            {
              id: "registry",
              header: "Registry",
              question: "Where should the package be published?",
              options: [
                { label: "Gitea", description: "the private registry" },
                { label: "npm", description: "public npmjs.org" },
              ],
              multiSelect: false,
              allowCustomAnswer: true,
            },
            {
              id: "steps",
              header: "Steps",
              question: "What else should happen?",
              options: [
                { label: "Push tag", description: "git push --tags" },
                { label: "Changelog", description: "update CHANGELOG.md" },
              ],
              multiSelect: true,
              allowCustomAnswer: false,
            },
          ],
        });
        return;
      }
      // "approve" in the prompt: ask for a risky command first, like an agent in Ask mode.
      if (/approv/i.test(text)) {
        resumeAfterApproval = bashNext;
        app.upsertActivity(`${turn}-approval`, "Approval needed (command) · rm -rf dist", "approval");
        app.setState("blocked");
        app.setPendingRequest({
          kind: "approval",
          requestId: `${turn}-approval`,
          title: "Run command",
          detail: "rm -rf dist && pnpm build",
          reason: "demo: Ask mode wants your OK for shell commands",
          options: [
            { decision: "accept", label: "Yes" },
            { decision: "acceptForSession", label: "Yes, and don't ask again this session" },
            { decision: "decline", label: "No" },
          ],
        });
        return;
      }
      bashNext();
    },
    onInterrupt: () => {
      stopStreaming();
      app.setState("ready");
      app.addNote("turn interrupted");
    },
    onCommand: ({ name, arg }) => {
      if (name === "side" || name === "btw") {
        app.openSideChat(arg);
        if (arg !== undefined) {
          sideLog.length = 0;
          sideReply(arg);
        } else {
          for (const event of sideLog) app.sideChatEvent(event);
        }
        return;
      }
      if (name === "effort") {
        const effort = {
          optionId: "effort",
          value: DEMO_EFFORTS[effortIndex]!,
          label: DEMO_EFFORTS[effortIndex]!,
          choices: DEMO_EFFORTS,
          choiceLabels: DEMO_EFFORTS,
          stated: undefined,
        };
        const apply = (value: string) => {
          effortIndex = DEMO_EFFORTS.indexOf(value);
          app.setEffort(value);
        };
        const value = arg === undefined ? undefined : matchEffort(effort, arg);
        if (value) apply(value);
        else if (arg !== undefined) app.addNote(`unknown effort "${arg}" — try ${DEMO_EFFORTS.join(", ")}`);
        else void app.pickEffort(effort).then((picked) => picked && apply(picked));
        return;
      }
      if (name === "help") {
        app.showWelcome(helpInfo());
        return;
      }
      if (name === "status") {
        app.showWelcome({
          title: "status",
          rows: [...DEMO_ROWS, ...app.statusRows()],
        });
        return;
      }
      app.addNote(`/${name} needs a server — not available in demo mode`);
    },
    onQuit: () => {
      stopStreaming();
      app.stop();
      process.exit(0);
    },
  });

  app.start();
  app.setTitle("t3code-tui demo");
  app.setModelLabel("demo / fake-model");
  app.setEffort(DEMO_EFFORTS[effortIndex]!);
  app.setSkills([
    { name: "deploy", description: "Ship the current branch to staging" },
    { name: "review", description: "Review the pending changes" },
    { name: "commit-by-convention", description: "Write a conventional commit" },
  ]);
  app.setGoal(
    { objective: "Make the flaky sync test pass ten runs in a row", status: "active", tokensUsed: 48_200, checks: 2 },
    true,
  );
  app.setState("ready");
  app.showWelcome({
    title: "t3code-tui demo",
    rows: DEMO_ROWS,
    hints: DEMO_HINTS,
  });
}
