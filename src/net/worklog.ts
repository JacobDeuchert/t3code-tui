import path from "node:path";
import type { OrchestrationThreadActivity } from "../../vendor/t3code/contracts/index.js";

export interface WorkLogLine {
  key: string;
  line: string;
  tone: "tool" | "approval" | "error";
}

type RecordValue = Record<string, unknown>;
type LifecycleStatus = "inProgress" | "completed" | "failed" | "declined" | "stopped";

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

function stripExitCode(value: string): string {
  return value.replace(/\s*<exited with exit code \d+>\s*$/iu, "").trim();
}

function formatCommand(value: unknown): string | null {
  const direct = asString(value);
  if (direct) return direct;
  if (!Array.isArray(value)) return null;
  const parts = value.map(asString).filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return parts.map((part) => (/\s|["'`]/u.test(part) ? `"${part.replace(/"/gu, '\\"')}"` : part)).join(" ");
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

function extractCommand(payload: RecordValue | null): string | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const input = asRecord(item?.input);
  const result = asRecord(item?.result);
  const itemType = asString(payload?.itemType);
  const detail = asString(payload?.detail);
  const candidates: unknown[] = [
    payload?.command,
    payload?.rawCommand,
    item?.command,
    input?.command,
    result?.command,
    data?.command,
    data?.rawCommand,
    itemType === "command_execution" && detail ? stripExitCode(detail) : null,
  ];
  for (const candidate of candidates) {
    const command = formatCommand(candidate);
    if (command) return unwrapShellCommand(command);
  }
  return null;
}

function addChangedFile(target: string[], seen: Set<string>, value: unknown): void {
  const path = asString(value);
  if (!path || seen.has(path)) return;
  seen.add(path);
  target.push(path);
}

function collectChangedFiles(
  value: unknown,
  target: string[],
  seen: Set<string>,
  depth: number,
): void {
  if (depth > 4 || target.length >= 12) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectChangedFiles(entry, target, seen, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  for (const field of ["path", "filePath", "relativePath", "filename", "newPath", "oldPath"]) {
    addChangedFile(target, seen, record[field]);
  }
  for (const field of [
    "item",
    "result",
    "input",
    "data",
    "changes",
    "files",
    "edits",
    "patch",
    "patches",
    "operations",
  ]) {
    if (field in record) collectChangedFiles(record[field], target, seen, depth + 1);
  }
}

function extractChangedFiles(payload: RecordValue | null): string[] {
  const files: string[] = [];
  collectChangedFiles(asRecord(payload?.data), files, new Set<string>(), 0);
  return files;
}

function extractToolCallId(payload: RecordValue | null): string | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  return (
    asString(data?.toolCallId) ??
    asString(item?.toolCallId) ??
    asString(payload?.toolCallId)
  );
}

function extractRequestId(payload: RecordValue | null): string | null {
  return asString(payload?.requestId) ?? asString(asRecord(payload?.metadata)?.requestId);
}

function extractLifecycleStatus(payload: RecordValue | null): LifecycleStatus | null {
  const status = payload?.status;
  return status === "inProgress" ||
    status === "completed" ||
    status === "failed" ||
    status === "declined" ||
    status === "stopped"
    ? status
    : null;
}

function normalizeLabel(value: string): string {
  return inline(value)
    .replace(/\s+started\s*$/iu, "")
    .replace(/\s+(?:complete|completed)\s*$/iu, "")
    .trim();
}

function fallbackKey(label: string, itemType: string, detail: string): string | null {
  const normalized = normalizeLabel(label);
  if (!normalized && !itemType && !detail) return null;
  return [itemType, normalized, detail].join("\u001f");
}

function changedFilesPreview(files: string[]): string | null {
  if (files.length === 0) return null;
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3 ? `${shown}, +${files.length - 3} more` : shown;
}

interface StructuredToolDetail {
  toolName: string;
  argument: string | null;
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

function parseStructuredToolDetail(detail: string | null): StructuredToolDetail | null {
  if (!detail) return null;
  const match = /^([A-Za-z_][\w-]*): (\{.*)$/su.exec(detail);
  if (!match?.[1] || !match[2]) return null;
  const toolName = match[1];
  try {
    const parsed: unknown = JSON.parse(match[2]);
    const args = asRecord(parsed);
    return {
      toolName,
      argument: args && !Array.isArray(parsed) ? extractStructuredToolArgument(toolName, args) : null,
    };
  } catch {
    return { toolName, argument: null };
  }
}

function isApprovalActivity(kind: string): boolean {
  return kind === "approval.requested" ||
    kind === "approval.resolved" ||
    kind === "user-input.requested" ||
    kind === "user-input.resolved";
}

export function activityToWorkLogLine(
  activity: OrchestrationThreadActivity,
): WorkLogLine | null {
  const approvalActivity = isApprovalActivity(activity.kind);
  if (activity.kind === "task.started") return null;
  if (activity.tone === "info" && !approvalActivity && activity.kind !== "tool.started") return null;

  const payload = asRecord(activity.payload);
  if (
    (activity.kind === "tool.updated" || activity.kind === "tool.completed") &&
    asString(payload?.detail)?.startsWith("ExitPlanMode:")
  ) {
    return null;
  }

  const label = normalizeLabel(
    asString(payload?.toolTitle) ?? asString(payload?.title) ?? activity.summary,
  );
  const rawDetail = asString(payload?.detail);
  const structuredDetail = parseStructuredToolDetail(rawDetail);
  const command = extractCommand(payload);
  const files = extractChangedFiles(payload);
  const detail = structuredDetail
    ? structuredDetail.argument
    : command ?? changedFilesPreview(files) ?? (rawDetail ? stripExitCode(rawDetail) : null);
  const status = extractLifecycleStatus(payload);
  const failedStatus = status === "failed" || status === "declined" || status === "stopped";

  const displayLabel = (structuredDetail?.toolName ?? label) || activity.summary;
  let line = displayLabel;
  if (failedStatus) {
    line = `${line} ✗${detail ? ` ${detail}` : ""} (${status})`;
  } else if (detail && normalizeLabel(detail).toLowerCase() !== displayLabel.toLowerCase()) {
    line = `${line} · ${detail}`;
  }
  if (activity.kind === "tool.started" || status === "inProgress") line = `${line} …`;

  const itemType = asString(payload?.itemType) ?? "";
  const key =
    extractToolCallId(payload) ??
    (approvalActivity ? extractRequestId(payload) : null) ??
    fallbackKey(label, itemType, rawDetail ?? "") ??
    activity.id;

  return {
    key,
    line: truncate(line),
    tone: approvalActivity
      ? "approval"
      : activity.tone === "error"
        ? "error"
        : activity.tone === "approval"
          ? "approval"
          : "tool",
  };
}
