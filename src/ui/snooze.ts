/** A snooze choice: what to show and when the thread wakes. */
export interface SnoozeOption {
  label: string;
  wake: Date;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function atTime(base: Date, hours: number, minutes: number, dayOffset = 0): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hours, minutes, 0, 0);
  return date;
}

const after = (now: Date, minutes: number): Date => new Date(now.getTime() + minutes * 60_000);

/**
 * Upstream's default snooze menu (DEFAULT_SNOOZE_PRESETS): 1h, 3h, today 18:00,
 * tomorrow 09:00, Monday 09:00 — soonest first, past times dropped.
 */
export function snoozePresets(now = new Date()): SnoozeOption[] {
  const daysToMonday = ((1 - now.getDay() + 7) % 7) || 7;
  return [
    { label: "1 hour", wake: after(now, 60) },
    { label: "3 hours", wake: after(now, 180) },
    { label: "today 18:00", wake: atTime(now, 18, 0) },
    { label: "tomorrow 09:00", wake: atTime(now, 9, 0, 1) },
    { label: "Monday 09:00", wake: atTime(now, 9, 0, daysToMonday) },
  ]
    .filter((option) => option.wake.getTime() > now.getTime())
    .sort((a, b) => a.wake.getTime() - b.wake.getTime());
}

/**
 * When `/snooze <arg>` wakes the thread: a duration (`30m`, `2h`, `1d`, `1h30m`),
 * a clock time (`18:00`, next occurrence) or a day (`tomorrow`, `monday`, at 09:00).
 */
export function parseSnooze(arg: string, now = new Date()): Date | undefined {
  const text = arg.trim().toLowerCase();
  const duration = /^(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(text);
  if (duration && text.length > 0) {
    const [, d = "0", h = "0", m = "0"] = duration;
    const minutes = Number(d) * 1440 + Number(h) * 60 + Number(m);
    return minutes > 0 ? after(now, minutes) : undefined;
  }
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (clock) {
    const today = atTime(now, Number(clock[1]), Number(clock[2]));
    return today.getTime() > now.getTime() ? today : atTime(now, Number(clock[1]), Number(clock[2]), 1);
  }
  if (text === "tomorrow") return atTime(now, 9, 0, 1);
  const weekday = WEEKDAYS.indexOf(text);
  if (weekday >= 0) return atTime(now, 9, 0, ((weekday - now.getDay() + 7) % 7) || 7);
  return undefined;
}

/** "Thu 14:05", or just "14:05" when it is today. */
export function formatWake(wake: Date, now = new Date()): string {
  const time = `${String(wake.getHours()).padStart(2, "0")}:${String(wake.getMinutes()).padStart(2, "0")}`;
  if (wake.toDateString() === now.toDateString()) return time;
  return `${wake.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
}
