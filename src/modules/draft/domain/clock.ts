export type ClockInterval = { start: Date; end: Date };

export type DailyWindow = { start: string; end: string; timeZone: string };

export const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_STEPS = 10_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

export function isTimeOfDay(value: unknown): value is string {
  return typeof value === "string" && TIME_OF_DAY.test(value);
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

function localParts(ms: number, timeZone: string) {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms)))
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  return parts;
}

function offsetAt(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

function localToUtc(localMs: number, timeZone: string): number {
  const first = localMs - offsetAt(localMs, timeZone);
  const second = localMs - offsetAt(first, timeZone);
  if (second === first) return first;
  return Math.max(first, second);
}

export function pauseWindows(
  window: DailyWindow,
  from: Date,
  to: Date,
): ClockInterval[] {
  const startMinutes = minutesOf(window.start);
  const endMinutes = minutesOf(window.end);
  if (startMinutes === endMinutes || to <= from) return [];
  const crossesMidnight = endMinutes < startMinutes;
  const today = localParts(from.getTime(), window.timeZone);
  const firstDay = Date.UTC(today.year, today.month - 1, today.day) - DAY_MS;

  const windows: ClockInterval[] = [];
  for (let day = firstDay; ; day += DAY_MS) {
    const start = localToUtc(day + startMinutes * MINUTE_MS, window.timeZone);
    if (start >= to.getTime()) break;
    const endDay = crossesMidnight ? day + DAY_MS : day;
    const end = localToUtc(endDay + endMinutes * MINUTE_MS, window.timeZone);
    if (end > from.getTime() && end > start)
      windows.push({ start: new Date(start), end: new Date(end) });
  }
  return windows;
}

function overlapMs(intervals: readonly ClockInterval[], from: number, to: number) {
  let total = 0;
  for (const { start, end } of intervals) {
    const s = Math.max(start.getTime(), from);
    const e = Math.min(end.getTime(), to);
    if (e > s) total += e - s;
  }
  return total;
}

function clip(intervals: readonly ClockInterval[], from: number, to: number) {
  return intervals
    .filter(({ start, end }) => end.getTime() > from && start.getTime() < to)
    .map(({ start, end }) => ({
      start: new Date(Math.max(start.getTime(), from)),
      end: new Date(Math.min(end.getTime(), to)),
    }));
}

export function mergeIntervals(
  intervals: readonly ClockInterval[],
): ClockInterval[] {
  const sorted = intervals
    .filter(({ start, end }) => end.getTime() > start.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const merged: ClockInterval[] = [];
  for (const { start, end } of sorted) {
    const last = merged.at(-1);
    if (last && start.getTime() <= last.end.getTime()) {
      if (end.getTime() > last.end.getTime()) last.end = new Date(end.getTime());
    } else {
      merged.push({ start: new Date(start.getTime()), end: new Date(end.getTime()) });
    }
  }
  return merged;
}

export function addActive(
  from: Date,
  activeSeconds: number,
  window: DailyWindow | null,
  extra: readonly ClockInterval[] = [],
): { deadline: Date; pauses: ClockInterval[] } {
  const start = from.getTime();
  const activeMs = Math.max(0, activeSeconds) * 1000;
  if (!window && extra.length === 0)
    return { deadline: new Date(start + activeMs), pauses: [] };

  let end = start + activeMs;
  let windows: ClockInterval[] = [];
  for (let step = 0; step < MAX_STEPS; step++) {
    windows = mergeIntervals([
      ...(window ? pauseWindows(window, from, new Date(end)) : []),
      ...extra,
    ]);
    const next = start + activeMs + overlapMs(windows, start, end);
    if (next === end) break;
    end = next;
  }
  return { deadline: new Date(end), pauses: clip(windows, start, end) };
}

export function activeSecondsBetween(
  from: Date,
  to: Date,
  pauses: readonly ClockInterval[],
): number {
  const start = from.getTime();
  const end = to.getTime();
  if (end <= start) return 0;
  return Math.round((end - start - overlapMs(pauses, start, end)) / 1000);
}

export function wallTimeBefore(
  deadline: Date,
  activeSeconds: number,
  pauses: readonly ClockInterval[],
): Date {
  let remaining = activeSeconds * 1000;
  let cursor = deadline.getTime();
  const sorted = [...pauses]
    .filter(({ start }) => start.getTime() < cursor)
    .sort((a, b) => b.start.getTime() - a.start.getTime());
  for (const { start, end } of sorted) {
    const pauseEnd = Math.min(end.getTime(), cursor);
    const run = cursor - pauseEnd;
    if (run >= remaining) return new Date(cursor - remaining);
    remaining -= run;
    cursor = Math.min(cursor, start.getTime());
  }
  return new Date(cursor - remaining);
}

export function pausedUntil(
  at: Date,
  pauses: readonly ClockInterval[],
): Date | null {
  const now = at.getTime();
  const current = pauses.find(
    ({ start, end }) => start.getTime() <= now && end.getTime() > now,
  );
  return current ? current.end : null;
}
