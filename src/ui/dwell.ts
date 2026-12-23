/** How long focus must stay before the user counts as looking at the thread. */
export const FOCUS_DWELL_MS = 300;

/**
 * Terminal focus as "the user is looking": true only once focus has stayed for
 * `FOCUS_DWELL_MS`, false at once on blur. When a herdr workspace closes, focus
 * passes through a neighbour before herdr moves it to the next inbox thread;
 * that must not mark the neighbour's thread read. Starts as looking: t3t is
 * started in the pane being looked at.
 */
export class FocusDwell {
  private looking = true;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onChange: () => void) {}

  get viewing(): boolean {
    return this.looking;
  }

  set(focused: boolean): void {
    if (!focused) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (!this.looking) return;
      this.looking = false;
      this.onChange();
      return;
    }
    if (this.looking || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.looking = true;
      this.onChange();
    }, FOCUS_DWELL_MS);
    // Never keeps a quitting t3t alive.
    this.timer.unref();
  }
}
