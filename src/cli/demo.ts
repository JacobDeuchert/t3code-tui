import { App } from "../ui/app.js";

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

const CHUNK_SIZE = 5;
const DELAYS_MS = [30, 45, 60, 80] as const;

export function runDemo(): void {
  let timer: NodeJS.Timeout | undefined;
  let nextMessageId = 1;

  const stopStreaming = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const app = new App({
    onSubmit: (text) => {
      stopStreaming();
      app.addUserMessage(text);
      app.setState("running");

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

      streamNext();
    },
    onInterrupt: () => {
      stopStreaming();
      app.setState("ready");
      app.addNote("turn interrupted");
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
  app.setState("ready");
  app.addNote(
    "demo mode — no server; Enter sends · Esc interrupts · Ctrl+C clears / double-quit",
  );
}
