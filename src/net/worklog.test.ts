import assert from "node:assert/strict";
import test from "node:test";
import type { OrchestrationThreadActivity } from "../../vendor/t3code/contracts/index.js";
import { activityToWorkLogLine } from "./worklog.js";

function activity(
  overrides: Partial<OrchestrationThreadActivity> & Pick<OrchestrationThreadActivity, "kind" | "summary">,
): OrchestrationThreadActivity {
  return {
    id: "activity-id",
    tone: "tool",
    payload: {},
    turnId: null,
    createdAt: "2026-08-15T00:00:00.000Z",
    ...overrides,
  } as OrchestrationThreadActivity;
}

test("command lifecycle shares a tool-call key and evolves in place", () => {
  const started = activityToWorkLogLine(activity({
    kind: "tool.started",
    summary: "Command run started",
    payload: { title: "Command run", data: { toolCallId: "call-1" } },
  }));
  const updated = activityToWorkLogLine(activity({
    kind: "tool.updated",
    summary: "Command run",
    payload: {
      title: "Command run",
      itemType: "command_execution",
      status: "inProgress",
      data: { toolCallId: "call-1", item: { command: ["pnpm", "test"] } },
    },
  }));
  const completed = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "Command run completed",
    payload: {
      title: "Command run",
      itemType: "command_execution",
      status: "completed",
      data: { toolCallId: "call-1", item: { result: { command: "pnpm test" } } },
    },
  }));

  assert.equal(started?.key, "call-1");
  assert.equal(updated?.key, "call-1");
  assert.equal(completed?.key, "call-1");
  assert.equal(started?.line, "Command run …");
  assert.equal(updated?.line, "Command run · pnpm test …");
  assert.equal(completed?.line, "Command run · pnpm test");
});

test("file changes show up to three recursively extracted paths", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: {
      itemType: "file_change",
      data: {
        item: {
          changes: [
            { path: "src/net/session.ts" },
            { filePath: "src/net/worklog.ts" },
            { filename: "src/net/worklog.test.ts" },
            { newPath: "README.md" },
          ],
        },
      },
    },
  }));

  assert.equal(
    result?.line,
    "File change · src/net/session.ts, src/net/worklog.ts, src/net/worklog.test.ts, +1 more",
  );
});

test("info bookkeeping and task starts are skipped", () => {
  assert.equal(activityToWorkLogLine(activity({
    kind: "checkpoint.captured",
    summary: "Checkpoint captured",
    tone: "info",
  })), null);
  assert.equal(activityToWorkLogLine(activity({
    kind: "task.started",
    summary: "Task started",
    tone: "tool",
  })), null);
});

test("approval request and resolution share requestId and use approval tone", () => {
  const requested = activityToWorkLogLine(activity({
    kind: "approval.requested",
    summary: "Command approval requested",
    tone: "approval",
    payload: { requestId: "request-1", detail: "pnpm test" },
  }));
  const resolved = activityToWorkLogLine(activity({
    kind: "approval.resolved",
    summary: "Approval resolved",
    tone: "info",
    payload: { requestId: "request-1" },
  }));

  assert.equal(requested?.key, "request-1");
  assert.equal(resolved?.key, "request-1");
  assert.equal(requested?.tone, "approval");
  assert.equal(resolved?.tone, "approval");
});

test("failed commands include an explicit lifecycle marker", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.updated",
    summary: "Command run",
    payload: {
      itemType: "command_execution",
      status: "failed",
      data: { toolCallId: "failed-call", command: "pnpm test" },
    },
  }));

  assert.equal(result?.line, "Command run ✗ pnpm test (failed)");
  assert.equal(result?.tone, "tool");
});

test("output is flattened and capped at 120 characters", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "Read",
    payload: { detail: `src/very/long/path\n${"x".repeat(180)}` },
  }));

  assert.equal(result?.line.includes("\n"), false);
  assert.equal(result?.line.length, 120);
  assert.equal(result?.line.endsWith("…"), true);
});

test("empty structured args on a started tool render only its tool name", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.started",
    summary: "Command run started",
    payload: { itemType: "command_execution", detail: "Bash: {}" },
  }));

  assert.equal(result?.line, "Bash …");
});

test("truncated structured args never expose partial JSON", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.updated",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "inProgress",
      detail: 'Write: {"file_path":"test/tictactoe.js","content":"partial',
    },
  }));

  assert.equal(result?.line, "Write …");
  assert.equal(result?.line.includes("{"), false);
});

test("Write renders file_path beneath cwd as a relative path", () => {
  const filePath = `${process.cwd()}/test/tictactoe.js`;
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: { itemType: "file_change", detail: `Write: ${JSON.stringify({ file_path: filePath })}` },
  }));

  assert.equal(result?.line, "Write · test/tictactoe.js");
});

test("Grep renders its pattern and path", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "Search",
    payload: { detail: 'Grep: {"pattern":"activityToWorkLogLine","path":"src/net"}' },
  }));

  assert.equal(result?.line, "Grep · activityToWorkLogLine · src/net");
});

test("structured args fall back to the first string-valued property", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "Tool call",
    payload: { detail: 'CustomTool: {"count":2,"target":"human-readable"}' },
  }));

  assert.equal(result?.line, "CustomTool · human-readable");
});

test("plain command detail remains unchanged", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "Command run",
    payload: { itemType: "command_execution", detail: "Bash: ls -la" },
  }));

  assert.equal(result?.line, "Command run · Bash: ls -la");
});

test("Write emits a capped added-lines body and uses the complete input path", () => {
  const content = ["\tline 1  ", ...Array.from({ length: 13 }, (_, index) => `line ${index + 2}`)].join("\n");
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "completed",
      detail: "Write: {}",
      data: {
        toolName: "Write",
        input: { file_path: `${process.cwd()}/test/write.ts`, content },
        result: {},
      },
    },
  }));

  assert.equal(result?.line, "Write · test/write.ts");
  assert.deepEqual(result?.body, [
    "+  line 1",
    ...Array.from({ length: 11 }, (_, index) => `+line ${index + 2}`),
    "… +2 more lines",
  ]);
});

test("Edit trims identical leading and trailing lines from its body", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "completed",
      detail: "Edit: {}",
      data: {
        toolName: "Edit",
        input: {
          file_path: `${process.cwd()}/src/net/worklog.ts`,
          old_string: "shared first\nold one\n\told two  \nshared last",
          new_string: "shared first\nnew one\n\tnew two  \nshared last",
        },
      },
    },
  }));

  assert.deepEqual(result?.body, ["-old one", "-  old two", "+new one", "+  new two"]);
});

test("MultiEdit separates edit blocks and caps the overall body", () => {
  const edits = Array.from({ length: 3 }, (_, editIndex) => ({
    old_string: Array.from({ length: 10 }, (_, lineIndex) => `old ${editIndex}-${lineIndex}`).join("\n"),
    new_string: Array.from({ length: 10 }, (_, lineIndex) => `new ${editIndex}-${lineIndex}`).join("\n"),
  }));
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "completed",
      detail: "MultiEdit: {}",
      data: {
        toolName: "MultiEdit",
        input: { file_path: `${process.cwd()}/src/many.ts`, edits },
      },
    },
  }));

  assert.equal(result?.body?.length, 24);
  assert.equal(result?.body?.includes("···"), true);
  assert.equal(result?.body?.at(-1), "… +33 more");
});

test("in-progress file changes do not emit a body", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.updated",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "inProgress",
      detail: "Write: {}",
      data: {
        toolName: "Write",
        input: { file_path: `${process.cwd()}/test/live.ts`, content: "not final" },
      },
    },
  }));

  assert.equal(result?.line, "Write · test/live.ts …");
  assert.equal(result?.body, undefined);
});

test("file changes without complete data keep their existing one-line fallback", () => {
  const result = activityToWorkLogLine(activity({
    kind: "tool.completed",
    summary: "File change",
    payload: {
      itemType: "file_change",
      status: "completed",
      detail: 'Write: {"file_path":"test/fallback.ts","content":"hello"}',
    },
  }));

  assert.equal(result?.line, "Write · test/fallback.ts");
  assert.equal(result?.body, undefined);
});

test("providerItemId keys the lifecycle when tool.started lacks payload.data", () => {
  const started = activityToWorkLogLine(
    activity({
      kind: "tool.started",
      summary: "Command run started",
      payload: { title: "Command run", itemType: "command_execution", detail: "Bash: {}" },
    }),
    { providerItemId: "item-9" },
  );
  const completed = activityToWorkLogLine(
    activity({
      kind: "tool.completed",
      summary: "Command run",
      payload: {
        title: "Command run",
        itemType: "command_execution",
        status: "completed",
        detail: "Bash: ls -la",
        data: { toolCallId: "call-9" },
      },
    }),
    { providerItemId: "item-9" },
  );
  assert.ok(started && completed);
  assert.equal(started.key, completed.key);
  assert.equal(started.key, "item-9");
});
