import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";

const wrap = (open: string, close: string) => (text: string) => `\x1b[${open}m${text}\x1b[${close}m`;

export const bold = wrap("1", "22");
export const dim = wrap("2", "22");
export const italic = wrap("3", "23");
export const underline = wrap("4", "24");
export const fg = (color: number) => wrap(`38;5;${color}`, "39");

export const colors = {
  accent: fg(75),
  user: fg(114),
  activity: fg(245),
  error: fg(203),
  warn: fg(179),
  muted: fg(242),
  diffAdd: fg(114),
  diffDel: fg(203),
};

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
