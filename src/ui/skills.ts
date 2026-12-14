import { Editor } from "@earendil-works/pi-tui";
import { SKILL_COLOR } from "./theme.js";
import { withGhostText } from "./suggestion.js";

const dimGhost = (text: string) => `\x1b[2m${text}\x1b[22m`;

/**
 * A `$name` skill mention as upstream's composer and server read it
 * (packages/shared/src/inlineSkills.ts): after a space or the line start,
 * not an amount like `$5` or `$2k`, and ending at a space or the line end.
 */
export const SKILL_MENTION =
  /(^|\s)\$(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/gu;

/** CSI (colors, the cursor's inverse video) and APC/OSC (pi-tui's cursor marker) sequences. */
const ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[_\]][^\x07\x1b]*(?:\x07|\x1b\\)/gy;

/**
 * Color the mentions of known skills in one rendered editor line. The line
 * may carry escape sequences, such as the fake cursor in the middle of a
 * mention; the color is opened again after each one, since the cursor ends
 * with a full reset.
 */
export function highlightSkills(line: string, skills: ReadonlySet<string>): string {
  if (skills.size === 0 || !line.includes("$")) return line;
  // The visible text, and where each of its characters sits in `line`.
  let plain = "";
  const offsets: number[] = [];
  for (let index = 0; index < line.length; ) {
    ESCAPE.lastIndex = index;
    const escape = ESCAPE.exec(line);
    if (escape) {
      index += escape[0].length;
      continue;
    }
    plain += line[index];
    offsets.push(index);
    index += 1;
  }
  const ranges: Array<[number, number]> = [];
  for (const match of plain.matchAll(SKILL_MENTION)) {
    if (!skills.has(match[2] ?? "")) continue;
    const start = match.index + (match[1]?.length ?? 0);
    ranges.push([offsets[start]!, offsets[match.index + match[0].length - 1]! + 1]);
  }
  if (ranges.length === 0) return line;
  let out = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    const mention = line.slice(start, end).replace(ESCAPE_GLOBAL, (escape) => escape + SKILL_COLOR);
    out += line.slice(cursor, start) + SKILL_COLOR + mention + "\x1b[39m";
    cursor = end;
  }
  return out + line.slice(cursor);
}

const ESCAPE_GLOBAL = new RegExp(ESCAPE.source, "g");

/** Marks the border lines while rendering, so only the text lines between them are colored. */
const BORDER_MARK = "\u0000";

/**
 * The prompt editor, with known skill mentions (`$name`) in their own color
 * and, while empty, the suggested next prompt dimmed after the cursor.
 */
export class SkillEditor extends Editor {
  private skillNames: ReadonlySet<string> = new Set();
  private ghost: string | undefined;

  /** Text shown dimmed while the prompt is empty; undefined shows nothing. */
  setGhostText(text: string | undefined): void {
    if (text === this.ghost) return;
    this.ghost = text;
    this.invalidate();
  }

  override render(width: number): string[] {
    const lines = this.renderSkills(width);
    const ghost = this.ghost;
    if (ghost === undefined || this.getText().length > 0 || this.isShowingAutocomplete()) return lines;
    // The first text line follows the top border.
    return lines.map((line, index) => (index === 1 ? withGhostText(line, ghost, dimGhost) : line));
  }

  setSkillNames(names: Iterable<string>): void {
    this.skillNames = new Set(names);
    this.invalidate();
  }

  private renderSkills(width: number): string[] {
    if (this.skillNames.size === 0) return super.render(width);
    const borderColor = this.borderColor;
    this.borderColor = (text) => BORDER_MARK + borderColor(text);
    let lines: string[];
    try {
      lines = super.render(width);
    } finally {
      this.borderColor = borderColor;
    }
    // Text lines sit between the top and bottom border; the completion list follows.
    const top = lines.findIndex((line) => line.includes(BORDER_MARK));
    const bottom = lines.findIndex((line, index) => index > top && line.includes(BORDER_MARK));
    return lines.map((line, index) => {
      if (line.includes(BORDER_MARK)) return line.replaceAll(BORDER_MARK, "");
      return index > top && index < bottom ? highlightSkills(line, this.skillNames) : line;
    });
  }
}
