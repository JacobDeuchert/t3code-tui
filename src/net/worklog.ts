import path from "node:path";
import type { OrchestrationV2TurnItem } from "../../vendor/t3code/contracts/index.js";
import { resolveT3McpToolId } from "../../vendor/t3code/shared/t3McpToolPresentation.js";
import type { ActivityGroup } from "./types.js";

export interface WorkLogLine {
  key: string;
  line: string;
  tone: "tool" | "approval" | "error";
  body?: readonly string[];
  /**
   * Set on lines that may collapse with neighbours of the same label: the UI
   * folds consecutive calls into one "label ×n" line showing the latest call.
   */
  group?: ActivityGroup;
}

type RecordValue = Record<string, unknown>;

const MAX_LINE_LENGTH = 120;

function asRecord(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" ? (value as RecordValue) : null;
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function inline(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function truncate(value: string, limit = MAX_LINE_LENGTH): string {
  const normalized = inline(value);
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit - 1).trimEnd()}…`;
}

function unwrapShellCommand(value: string): string {
  const split = /^\s*(?<executable>"[^"]+"|'[^']+'|\S+)(?:\s+(?<rest>[\s\S]+))?$/u.exec(value);
  const executable = split?.groups?.executable?.replace(/^['"]|['"]$/gu, "").replace(/\\/gu, "/");
  const shell = executable?.split("/").at(-1)?.toLowerCase();
  const rest = split?.groups?.rest;
  if (!shell || !rest) return value;
  const flag = shell === "pwsh" || shell === "pwsh.exe" || shell === "powershell" || shell === "powershell.exe"
    ? /(?:^|\s)-command\s+/iu
    : shell === "cmd" || shell === "cmd.exe"
      ? /(?:^|\s)\/c\s+/iu
      : shell === "bash" || shell === "sh" || shell === "zsh"
        ? /(?:^|\s)-(?:l)?c\s+/iu
        : null;
  const match = flag?.exec(rest);
  if (!match) return value;
  const command = rest.slice(match.index + match[0].length).trim();
  if (
    (command.startsWith("'") && command.endsWith("'")) ||
    (command.startsWith('"') && command.endsWith('"'))
  ) {
    return command.slice(1, -1).trim() || value;
  }
  return command;
}

function displayPath(value: string): string {
  if (!path.isAbsolute(value)) return value;
  const relative = path.relative(process.cwd(), value);
  if (relative === "") return ".";
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return relative;
  }
  return value;
}

function firstString(record: RecordValue, fields: ReadonlyArray<string>): string | null {
  for (const field of fields) {
    const value = asString(record[field]);
    if (value) return value;
  }
  return null;
}

function extractStructuredToolArgument(toolName: string, args: RecordValue): string | null {
  const tool = toolName.toLowerCase();
  const pathValue = firstString(args, ["file_path", "path", "filePath", "notebook_path"]);
  const pattern = asString(args.pattern);
  if ((tool === "grep" || tool === "glob") && pattern) {
    return pathValue ? `${pattern} · ${displayPath(pathValue)}` : pattern;
  }
  if (pathValue) return displayPath(pathValue);

  const url = asString(args.url);
  if (url) return url;
  const description = asString(args.description);
  if (description) return description;
  const prompt = asString(args.prompt);
  if (prompt) return truncate(prompt, 80);
  const subject = asString(args.subject);
  if (subject) return subject;
  const query = asString(args.query);
  if (query) return query;

  for (const value of Object.values(args)) {
    const candidate = asString(value);
    if (candidate) return candidate;
  }
  return null;
}

const BODY_LINE_LENGTH = 200;

function bodyLines(value: string): string[] {
  const lines = value.replace(/\r\n?/gu, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => {
    const normalized = line.replace(/\t/gu, "  ").replace(/\s+$/gu, "");
    return normalized.length <= BODY_LINE_LENGTH - 1
      ? normalized
      : `${normalized.slice(0, BODY_LINE_LENGTH - 2).trimEnd()}…`;
  });
}

function prefixedBody(lines: ReadonlyArray<string>, prefix: "+" | "-", limit: number): string[] {
  const shown = lines.slice(0, limit).map((line) => `${prefix}${line}`);
  if (lines.length > limit) shown.push(`… +${lines.length - limit} more`);
  return shown;
}

function writeBody(content: string): string[] {
  const lines = bodyLines(content);
  if (lines.length === 0) return [];
  const shown = lines.slice(0, 12).map((line) => `+${line}`);
  if (lines.length > 12) shown.push(`… +${lines.length - 12} more lines`);
  return shown;
}

function editBody(oldValue: string, newValue: string): string[] {
  const oldLines = bodyLines(oldValue);
  const newLines = bodyLines(newValue);
  while (oldLines.length > 0 && newLines.length > 0 && oldLines[0] === newLines[0]) {
    oldLines.shift();
    newLines.shift();
  }
  while (
    oldLines.length > 0 &&
    newLines.length > 0 &&
    oldLines.at(-1) === newLines.at(-1)
  ) {
    oldLines.pop();
    newLines.pop();
  }
  return [...prefixedBody(oldLines, "-", 8), ...prefixedBody(newLines, "+", 8)];
}

function capMultiEditBody(lines: string[]): string[] {
  if (lines.length <= 24) return lines;
  return [...lines.slice(0, 23), `… +${lines.length - 23} more`];
}

function asText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Unified-diff text (Codex) → its +/- lines, without file headers. */
function unifiedDiffBody(diff: string): readonly string[] | undefined {
  const changed = bodyLines(diff).filter(
    (line) => /^[+-]/u.test(line) && !line.startsWith("+++") && !line.startsWith("---"),
  );
  if (changed.length === 0) return undefined;
  return capMultiEditBody(changed);
}

/**
 * Body for a file_change item. Claude puts its structured tool result (JSON:
 * oldString/newString, or content for a create) into diffStr; other providers
 * send oldStr/newStr or a unified diff.
 */
function fileChangeBody(
  item: Extract<OrchestrationV2TurnItem, { type: "file_change" }>,
): readonly string[] | undefined {
  if (item.oldStr !== undefined && item.newStr !== undefined) {
    const body = editBody(item.oldStr, item.newStr);
    return body.length > 0 ? body : undefined;
  }
  const diff = item.diffStr;
  if (!diff) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(diff);
  } catch {
    return unifiedDiffBody(diff);
  }
  const result = asRecord(parsed);
  if (!result) return undefined;
  const edits = result.edits;
  if (Array.isArray(edits)) {
    const blocks: string[][] = [];
    for (const value of edits) {
      const edit = asRecord(value);
      const oldValue = asText(edit?.old_string ?? edit?.oldString);
      const newValue = asText(edit?.new_string ?? edit?.newString);
      if (oldValue === null || newValue === null) continue;
      const block = editBody(oldValue, newValue);
      if (block.length > 0) blocks.push(block);
    }
    if (blocks.length === 0) return undefined;
    return capMultiEditBody(blocks.flatMap((block, index) => (index === 0 ? block : ["···", ...block])));
  }
  const oldValue = asText(result.oldString ?? result.old_string);
  const newValue = asText(result.newString ?? result.new_string);
  if (oldValue !== null && newValue !== null) {
    const body = editBody(oldValue, newValue);
    return body.length > 0 ? body : undefined;
  }
  const content = asText(result.content);
  if (content !== null) {
    const body = writeBody(content);
    return body.length > 0 ? body : undefined;
  }
  return undefined;
}

function isFileCreate(item: Extract<OrchestrationV2TurnItem, { type: "file_change" }>): boolean {
  if (item.changes?.some((change) => change.operation === "add" || change.operation === "create")) {
    return true;
  }
  if (!item.diffStr) return false;
  try {
    return asRecord(JSON.parse(item.diffStr))?.type === "create";
  } catch {
    return false;
  }
}

const RUNNING_STATUSES = new Set<OrchestrationV2TurnItem["status"]>(["idle", "pending", "running", "waiting"]);
const FAILED_STATUSES = new Set<OrchestrationV2TurnItem["status"]>(["failed", "cancelled", "interrupted"]);

function compose(
  item: OrchestrationV2TurnItem,
  label: string,
  detail: string | null,
  options: {
    failed?: boolean;
    tone?: WorkLogLine["tone"];
    body?: readonly string[] | undefined;
    groupable?: boolean;
  } = {},
): WorkLogLine {
  const failed = options.failed === true || FAILED_STATUSES.has(item.status);
  const running = RUNNING_STATUSES.has(item.status);
  let suffix = "";
  if (failed) {
    suffix = ` ✗${detail ? ` ${detail}` : ""} (${FAILED_STATUSES.has(item.status) ? item.status : "failed"})`;
  } else if (detail && inline(detail).toLowerCase() !== label.toLowerCase()) {
    suffix = ` · ${detail}`;
  }
  if (running) suffix = `${suffix} …`;
  return {
    key: item.id,
    line: truncate(label + suffix),
    tone: options.tone ?? "tool",
    ...(options.body && options.body.length > 0 ? { body: options.body } : {}),
    ...(options.groupable ? { group: { label, suffix, failed, running } } : {}),
  };
}

const SEND_TO_USER_MAX_LENGTH = 4_000;
const MAX_ENVELOPE_DEPTH = 4;

/**
 * The payload of an MCP tool result, unwrapped from the envelopes providers
 * put around it (JSON strings, content-block arrays, structuredContent).
 * A lean take on upstream's shared/toolOutput readResult.
 */
function readToolResult(value: unknown, depth = 0): { data?: RecordValue; failed: boolean } {
  if (depth > MAX_ENVELOPE_DEPTH) return { failed: false };
  if (typeof value === "string") {
    try {
      return readToolResult(JSON.parse(value), depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    let data: RecordValue | undefined;
    let failed = false;
    for (const block of value) {
      const text = asRecord(block)?.text;
      const result = readToolResult(asRecord(text)?.text ?? text, depth + 1);
      data ??= result.data;
      failed ||= result.failed;
    }
    return { ...(data ? { data } : {}), failed };
  }
  const record = asRecord(value);
  if (!record) return { failed: false };
  const failed = record.isError === true || record.is_error === true || record.error != null;
  const content = record.structuredContent ?? record.content;
  if (content !== undefined) {
    const nested = readToolResult(content, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: record, failed };
}

/**
 * What a `send_to_user` call means for the transcript: `undefined` for any
 * other item; `"pending"` while it runs (nothing to show yet); the text it
 * showed the user once it completed; `null` when it failed, so it stays a tool line.
 */
export function sentMessageFromTurnItem(item: OrchestrationV2TurnItem): string | "pending" | null | undefined {
  if (item.type !== "dynamic_tool" || resolveT3McpToolId(item.toolName) !== "send_to_user") return undefined;
  if (RUNNING_STATUSES.has(item.status)) return "pending";
  if (item.status !== "completed") return null;
  const valid = (text: unknown): text is string =>
    typeof text === "string" && text.trim() !== "" && text.length <= SEND_TO_USER_MAX_LENGTH;
  const result = readToolResult(item.output);
  if (result.failed) return null;
  const sent = result.data?.sentMessage;
  if (valid(sent)) return sent;
  // The server echoes the input verbatim; the wire may withhold the output.
  const input = asRecord(item.input)?.message;
  return valid(input) ? input : null;
}

/**
 * The page an `html_render` call published; `"pending"` while it runs. Undefined
 * for any other item and for a failed call, which stays a tool line.
 */
export function htmlRenderFromTurnItem(
  item: OrchestrationV2TurnItem,
): { attachmentId: string; title: string } | "pending" | undefined {
  if (item.type !== "dynamic_tool" || resolveT3McpToolId(item.toolName) !== "html_render") return undefined;
  if (RUNNING_STATUSES.has(item.status)) return "pending";
  if (item.status !== "completed") return undefined;
  const result = readToolResult(item.output);
  if (result.failed) return undefined;
  const reference = asRecord(result.data?.htmlRender);
  const attachmentId = asString(reference?.attachmentId);
  if (!attachmentId || attachmentId.length > 256) return undefined;
  return { attachmentId, title: truncate(asString(reference?.title) ?? "HTML") };
}

/**
 * One compact transcript line per tool-like turn item, keyed by the item id
 * (stable across its updates). Messages, reasoning and server bookkeeping
 * return null — they are rendered elsewhere or not at all.
 */
export function turnItemToWorkLogLine(item: OrchestrationV2TurnItem): WorkLogLine | null {
  switch (item.type) {
    case "command_execution": {
      // Workspace setup is server bookkeeping (upstream turnItemIsWorkspacePreparation);
      // preparation failures arrive as their own error item.
      if (item.input === "Preparing workspace") return null;
      const command = unwrapShellCommand(inline(item.input));
      const failed =
        item.outputIndicatesFailure === true || (item.exitCode !== undefined && item.exitCode !== 0);
      return compose(item, "Bash", command || null, { failed, groupable: true });
    }
    case "file_change": {
      const label = item.title?.trim() || (isFileCreate(item) ? "Write" : "Edit");
      const settled = item.status === "completed" || item.status === "failed";
      return compose(item, label, displayPath(item.fileName), {
        body: settled ? fileChangeBody(item) : undefined,
      });
    }
    case "dynamic_tool": {
      const toolName = item.toolName ?? item.title?.trim() ?? "Tool";
      if (toolName === "ExitPlanMode") return null;
      const input = asRecord(item.input);
      const argument = input && !Array.isArray(item.input) ? extractStructuredToolArgument(toolName, input) : null;
      // Upstream titles (e.g. "Skill: name") beat the raw tool name when present.
      const label = item.title?.startsWith("Skill:") ? item.title : toolName;
      return compose(item, label, argument, { groupable: true });
    }
    case "file_search": {
      const label = item.title?.trim() || "Search";
      return compose(item, label, item.pattern ?? null, { groupable: true });
    }
    case "web_search":
      return compose(item, "WebSearch", item.patterns?.join(", ") ?? item.title ?? null, {
        groupable: true,
      });
    case "subagent":
      return compose(item, "Agent", item.progress ?? truncate(item.prompt, 80));
    case "todo_list": {
      const done = item.steps.filter((step) => step.status === "completed").length;
      return compose(item, "Todos", `${done}/${item.steps.length} done`);
    }
    case "approval_request":
      return compose(item, `Approval needed (${item.requestKind})`, item.prompt ?? item.appName ?? null, {
        tone: "approval",
      });
    case "user_input_request":
      return compose(item, "Question", item.questions[0]?.question ?? null, { tone: "approval" });
    case "error":
      return { key: item.id, line: truncate(`Error · ${item.failure.message}`), tone: "error" };
    case "compaction":
      return compose(item, "Context compacted", null);
    case "system_notice":
      return compose(item, item.message, null);
    default:
      return null;
  }
}
