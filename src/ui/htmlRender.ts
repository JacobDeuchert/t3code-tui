import { type Component, getCapabilities, Image, truncateToWidth } from "@earendil-works/pi-tui";
import type { HtmlRender } from "../net/types.js";
import { bold, colors, dim } from "./theme.js";

/** CSS pixels per terminal column: about the text size of the terminal around it. */
const CSS_PX_PER_COLUMN = 8;
/** The width T3 asks agents to design for, and the narrowest worth laying out. */
const MAX_WIDTH = 728;
const MIN_WIDTH = 360;
/** An image taller than the screen can't be scrolled smoothly; keep some text in view. */
const MAX_HEIGHT_FRACTION = 0.7;

export function captureWidth(columns: number): number {
  // Steps, so small resizes reuse the cached image.
  const width = Math.floor(((columns - 2) * CSS_PX_PER_COLUMN) / 40) * 40;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width));
}

/** A page the agent showed with `html_render`: its title, then a still image of it. */
export class HtmlRenderBlock implements Component {
  private image: Image | undefined;
  private status: string;

  constructor(
    private readonly render_: HtmlRender,
    columns: number,
    rows: number,
    onChange: () => void,
  ) {
    if (!getCapabilities().images) {
      this.status = dim(" · this terminal can't show images");
      return;
    }
    this.status = dim(" · rendering…");
    const width = captureWidth(columns);
    render_.capture(width).then(
      (png) => {
        this.status = "";
        this.image = new Image(
          png.toString("base64"),
          "image/png",
          { fallbackColor: colors.muted },
          {
            maxWidthCells: Math.ceil(width / CSS_PX_PER_COLUMN),
            maxHeightCells: Math.max(5, Math.floor(rows * MAX_HEIGHT_FRACTION)),
          },
        );
        onChange();
      },
      (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.status = colors.error(` · could not render: ${reason.replace(/\s+/g, " ")}`);
        onChange();
      },
    );
  }

  invalidate(): void {
    this.image?.invalidate();
  }

  render(width: number): string[] {
    const title = this.render_.title.replace(/[\p{Cc}\p{Cf}]/gu, " ");
    const header = truncateToWidth(colors.accent("▣ ") + bold(title) + this.status, width);
    return ["", header, ...(this.image?.render(width) ?? [])];
  }
}
