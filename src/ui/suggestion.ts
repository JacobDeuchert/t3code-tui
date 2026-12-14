import { visibleWidth } from "@earendil-works/pi-tui";

/** pi-tui's fake cursor at the end of a line: an inverse-video space. */
const END_CURSOR = "\x1b[7m \x1b[0m";

/**
 * Show `ghost` after the cursor of an empty editor line, in the room its
 * padding takes up (one column kept free), cut with an ellipsis when it
 * doesn't fit. Lines without the end-of-line cursor are returned unchanged.
 */
export function withGhostText(line: string, ghost: string, color: (text: string) => string): string {
  const at = line.indexOf(END_CURSOR);
  if (at < 0) return line;
  const end = at + END_CURSOR.length;
  const padding = line.slice(end);
  if (padding.trim().length > 0) return line;
  const room = padding.length - 1;
  if (room < 2) return line;
  const shown = fitToWidth(ghost.replace(/\s+/g, " ").trim(), room);
  return line.slice(0, end) + color(shown) + " ".repeat(padding.length - visibleWidth(shown));
}

/** Plain `text` cut to `width` columns, ending in an ellipsis when cut. */
function fitToWidth(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  let out = "";
  for (const char of text) {
    if (visibleWidth(out + char) > width - 1) break;
    out += char;
  }
  return `${out}…`;
}
