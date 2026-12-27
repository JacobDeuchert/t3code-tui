import assert from "node:assert/strict";
import test from "node:test";
import type { OrchestrationV2TurnItem } from "../../vendor/t3code/contracts/index.js";
import { htmlRenderFromTurnItem, sentMessageFromTurnItem, turnItemToWorkLogLine } from "./worklog.js";

type ItemOf<T extends OrchestrationV2TurnItem["type"]> = Extract<OrchestrationV2TurnItem, { type: T }>;

function item<T extends OrchestrationV2TurnItem["type"]>(
  type: T,
  // Loose on purpose: fixtures skip branded-id ceremony.
  fields: { [K in keyof Omit<ItemOf<T>, "type">]?: unknown },
): OrchestrationV2TurnItem {
  return {
    id: "item-1",
    threadId: "thread-1",
    runId: "run-1",
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: null,
    type,
    ...fields,
  } as unknown as OrchestrationV2TurnItem;
}

test("command execution is keyed by item id and evolves in place", () => {
  const running = turnItemToWorkLogLine(item("command_execution", { status: "running", input: "pnpm test" }));
  const done = turnItemToWorkLogLine(item("command_execution", { input: "pnpm test", exitCode: 0 }));
  assert.equal(running?.key, "item-1");
  assert.equal(done?.key, "item-1");
  assert.equal(running?.line, "Bash · pnpm test …");
  assert.equal(done?.line, "Bash · pnpm test");
});

test("workspace preparation is not a work-log line", () => {
  assert.equal(turnItemToWorkLogLine(item("command_execution", { input: "Preparing workspace" })), null);
});

test("shell wrappers are unwrapped from commands", () => {
  const result = turnItemToWorkLogLine(item("command_execution", { input: "/bin/zsh -lc 'ls -la'" }));
  assert.equal(result?.line, "Bash · ls -la");
});

test("failed commands include an explicit marker", () => {
  const byExit = turnItemToWorkLogLine(item("command_execution", { input: "pnpm test", exitCode: 1 }));
  const byStatus = turnItemToWorkLogLine(
    item("command_execution", { status: "interrupted", input: "pnpm test" }),
  );
  assert.equal(byExit?.line, "Bash ✗ pnpm test (failed)");
  assert.equal(byStatus?.line, "Bash ✗ pnpm test (interrupted)");
  assert.equal(byExit?.tone, "tool");
});

test("output is flattened and capped at 120 characters", () => {
  const result = turnItemToWorkLogLine(
    item("command_execution", { input: `echo ${"x".repeat(80)}\n${"y".repeat(80)}` }),
  );
  assert.equal(result?.line.includes("\n"), false);
  assert.equal(result?.line.length, 120);
  assert.equal(result?.line.endsWith("…"), true);
});

test("dynamic tools render the tool name and its structured argument", () => {
  const read = turnItemToWorkLogLine(
    item("dynamic_tool", {
      toolName: "Read",
      title: `Read ${process.cwd()}/src/net/session.ts`,
      input: { file_path: `${process.cwd()}/src/net/session.ts` },
    }),
  );
  const grep = turnItemToWorkLogLine(
    item("dynamic_tool", { toolName: "Grep", input: { pattern: "turnItem", path: "src/net" } }),
  );
  const custom = turnItemToWorkLogLine(
    item("dynamic_tool", { toolName: "CustomTool", input: { count: 3, label: "human-readable" } }),
  );
  assert.equal(read?.line, "Read · src/net/session.ts");
  assert.equal(grep?.line, "Grep · turnItem · src/net");
  assert.equal(custom?.line, "CustomTool · human-readable");
});

test("skill titles win over the raw tool name; ExitPlanMode is hidden", () => {
  const skill = turnItemToWorkLogLine(
    item("dynamic_tool", { toolName: "Skill", title: "Skill: commit", input: { skill: "commit" } }),
  );
  assert.equal(skill?.line, "Skill: commit · commit");
  assert.equal(turnItemToWorkLogLine(item("dynamic_tool", { toolName: "ExitPlanMode", input: {} })), null);
});

test("Claude edits render a trimmed -/+ body from the structured result", () => {
  const result = turnItemToWorkLogLine(
    item("file_change", {
      fileName: `${process.cwd()}/src/a.ts`,
      diffStr: JSON.stringify({
        filePath: `${process.cwd()}/src/a.ts`,
        oldString: "same\nold one\n  old two\nsame end",
        newString: "same\nnew one\n  new two\nsame end",
      }),
    }),
  );
  assert.equal(result?.line, "Edit · src/a.ts");
  assert.deepEqual(result?.body, ["-old one", "-  old two", "+new one", "+  new two"]);
});

test("Claude writes render as Write with a capped added-lines body", () => {
  const content = Array.from({ length: 14 }, (_, index) => `line ${index + 1}`).join("\n");
  const result = turnItemToWorkLogLine(
    item("file_change", {
      fileName: "test/write.ts",
      diffStr: JSON.stringify({ type: "create", filePath: "test/write.ts", content }),
    }),
  );
  assert.equal(result?.line, "Write · test/write.ts");
  assert.equal(result?.body?.length, 13);
  assert.equal(result?.body?.[0], "+line 1");
  assert.equal(result?.body?.at(-1), "… +2 more lines");
});

test("multi-edit results separate blocks and cap the overall body", () => {
  const edits = Array.from({ length: 6 }, (_, index) => ({
    old_string: Array.from({ length: 4 }, (__, line) => `old ${index}.${line}`).join("\n"),
    new_string: Array.from({ length: 4 }, (__, line) => `new ${index}.${line}`).join("\n"),
  }));
  const result = turnItemToWorkLogLine(
    item("file_change", { fileName: "src/many.ts", diffStr: JSON.stringify({ edits }) }),
  );
  assert.equal(result?.body?.length, 24);
  assert.equal(result?.body?.includes("···"), true);
  assert.equal(result?.body?.at(-1), "… +30 more");
});

test("unified diffs and oldStr/newStr pairs also produce bodies", () => {
  const diff = turnItemToWorkLogLine(
    item("file_change", {
      fileName: "src/b.ts",
      diffStr: "--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-before\n+after\n",
    }),
  );
  const pair = turnItemToWorkLogLine(
    item("file_change", { fileName: "src/c.ts", oldStr: "x = 1", newStr: "x = 2" }),
  );
  assert.deepEqual(diff?.body, ["-before", "+after"]);
  assert.deepEqual(pair?.body, ["-x = 1", "+x = 2"]);
});

test("in-progress file changes do not emit a body", () => {
  const result = turnItemToWorkLogLine(
    item("file_change", {
      status: "running",
      fileName: "test/live.ts",
      diffStr: JSON.stringify({ type: "create", content: "x" }),
    }),
  );
  assert.equal(result?.line, "Write · test/live.ts …");
  assert.equal(result?.body, undefined);
});

test("approvals and questions use the approval tone; errors the error tone", () => {
  const approval = turnItemToWorkLogLine(
    item("approval_request", { status: "waiting", requestId: "r1", requestKind: "command", prompt: "rm -rf dist" }),
  );
  const question = turnItemToWorkLogLine(
    item("user_input_request", {
      status: "waiting",
      requestId: "r2",
      questions: [{ id: "q", header: "Pick", question: "Which DB?", options: [] }],
    }),
  );
  const error = turnItemToWorkLogLine(
    item("error", { failure: { class: "provider_error", message: "rate limited", code: null, retryable: true } }),
  );
  assert.equal(approval?.tone, "approval");
  assert.equal(approval?.line, "Approval needed (command) · rm -rf dist …");
  assert.equal(question?.tone, "approval");
  assert.equal(question?.line, "Question · Which DB? …");
  assert.equal(error?.tone, "error");
  assert.equal(error?.line, "Error · rate limited");
});

test("todo lists summarize progress", () => {
  const result = turnItemToWorkLogLine(
    item("todo_list", {
      planId: "p1",
      steps: [
        { id: "1", text: "a", status: "completed" },
        { id: "2", text: "b", status: "running" },
      ],
    }),
  );
  assert.equal(result?.line, "Todos · 1/2 done");
});

test("messages, reasoning and bookkeeping items are not work-log lines", () => {
  for (const type of ["user_message", "assistant_message", "reasoning", "checkpoint", "run_interrupt_request"] as const) {
    assert.equal(turnItemToWorkLogLine(item(type, {})), null, type);
  }
});

test("tool calls carry group info; file edits and errors stay standalone", () => {
  const bash = turnItemToWorkLogLine(item("command_execution", { status: "running", input: "ls" }));
  assert.deepEqual(bash?.group, { label: "Bash", suffix: " · ls …", failed: false, running: true });
  const edit = turnItemToWorkLogLine(item("file_change", { fileName: "a.ts", oldStr: "a", newStr: "b" }));
  assert.equal(edit?.group, undefined);
  const failure = turnItemToWorkLogLine(
    item("error", { failure: { message: "boom" } }),
  );
  assert.equal(failure?.group, undefined);
});

test("send_to_user yields its text once completed, under any MCP prefix", () => {
  const message = "## Draft\n\nStill **timing out**.";
  const sendToUser = (fields: Record<string, unknown>) =>
    sentMessageFromTurnItem(
      item("dynamic_tool", { toolName: "mcp__t3-code__send_to_user", input: { message }, ...fields }),
    );
  // Claude: content blocks carrying the handler's JSON.
  const output = {
    content: [{ type: "text", text: JSON.stringify({ sentMessage: message, message: "Shown to the user." }) }],
  };
  assert.equal(sendToUser({ output }), message);
  assert.equal(sendToUser({ output: { structuredContent: { sentMessage: message } } }), message);
  assert.equal(sendToUser({ status: "running" }), "pending");
  // Output withheld on the wire: the input is what the server echoed.
  assert.equal(sendToUser({ outputOmitted: true }), message);
  assert.equal(
    sentMessageFromTurnItem(item("dynamic_tool", { toolName: "send_to_user", input: { message } })),
    message,
  );
});

test("failed send_to_user stays a tool line; other tools are untouched", () => {
  const failed = item("dynamic_tool", {
    toolName: "send_to_user",
    input: { message: "hi" },
    output: { isError: true, content: [{ type: "text", text: "too long" }] },
  });
  assert.equal(sentMessageFromTurnItem(failed), null);
  assert.equal(
    sentMessageFromTurnItem(item("dynamic_tool", { toolName: "send_to_user", status: "failed", input: { message: "hi" } })),
    null,
  );
  assert.equal(sentMessageFromTurnItem(item("dynamic_tool", { toolName: "Grep", input: {} })), undefined);
  assert.equal(sentMessageFromTurnItem(item("command_execution", { input: "ls" })), undefined);
});

test("html_render exposes its published page once completed", () => {
  const htmlRender = { attachmentId: "thread-1-html", title: "Sales", height: 300 };
  const render = (fields: object) =>
    htmlRenderFromTurnItem(item("dynamic_tool", { toolName: "mcp__t3-code__html_render", ...fields }));
  const output = [{ type: "text", text: JSON.stringify({ htmlRender }) }];
  assert.deepEqual(render({ output }), { attachmentId: "thread-1-html", title: "Sales" });
  assert.equal(render({ output, status: "running" }), "pending");
  assert.equal(render({ output, status: "failed" }), undefined);
  assert.equal(render({ output: { isError: true, content: output } }), undefined);
  assert.equal(render({ output, toolName: "mcp__t3-code__html_preview" }), undefined);
});
