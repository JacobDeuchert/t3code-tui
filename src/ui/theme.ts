import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";

const wrap = (open: string, close: string) => (text: string) => `\x1b[${open}m${text}\x1b[${close}m`;

export const bold = wrap("1", "22");
export const dim = wrap("2", "22");
export const italic = wrap("3", "23");
export const underline = wrap("4", "24");
export const fg = (color: number) => wrap(`38;5;${color}`, "39");

/** Skill mentions (`$name`) in the prompt; an open sequence, closed with `\x1b[39m`. */
export const SKILL_COLOR = "\x1b[38;5;176m";

export const colors = {
  accent: fg(75),
  user: fg(114),
  promptBackground: wrap("48;5;235;38;5;252", "39;49"),
  activity: fg(245),
  error: fg(203),
  warn: fg(179),
  muted: fg(242),
  skill: fg(176),
  diffAdd: fg(114),
  diffDel: fg(203),
};

/** Diff-colored body line of an activity: leading +/- green/red, the rest dim. */
export function colorDiffLine(line: string): string {
  if (line.startsWith("+")) return colors.diffAdd(line);
  if (line.startsWith("-")) return colors.diffDel(line);
  return dim(line);
}

/** An activity line ("⏺ Bash · ls") with its indented body below, colored by tone. */
export function formatActivity(
  line: string,
  tone: "tool" | "approval" | "error",
  body?: readonly string[],
): string {
  const color = tone === "error" ? colors.error : tone === "approval" ? colors.warn : colors.activity;
  let rendered = color(`⏺ ${line}`);
  if (body && body.length > 0) rendered += "\n" + body.map((raw) => `  ${colorDiffLine(raw)}`).join("\n");
  return rendered;
}

export const selectListTheme: SelectListTheme = {
  selectedPrefix: colors.accent,
  selectedText: bold,
  description: colors.muted,
  scrollInfo: colors.muted,
  noMatch: colors.muted,
};

export const editorTheme: EditorTheme = {
  borderColor: colors.muted,
  selectList: selectListTheme,
};

export const markdownTheme: MarkdownTheme = {
  heading: (t) => bold(colors.accent(t)),
  link: underline,
  linkUrl: colors.muted,
  code: fg(216),
  codeBlock: fg(252),
  codeBlockBorder: colors.muted,
  quote: colors.muted,
  quoteBorder: colors.muted,
  hr: colors.muted,
  listBullet: colors.accent,
  bold,
  italic,
  strikethrough: wrap("9", "29"),
  underline,
};
