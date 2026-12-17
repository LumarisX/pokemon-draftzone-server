export type BucketUnit = "day" | "week" | "month";

export const BUCKET_UNITS: readonly BucketUnit[] = ["day", "week", "month"];

export interface BucketCount {
  date: Date;
  count: number;
}

export function bucketStart(date: Date, unit: BucketUnit): Date {
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  if (unit === "week") start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  if (unit === "month") start.setUTCDate(1);
  return start;
}

function nextBucket(date: Date, unit: BucketUnit): Date {
  const d = new Date(date);
  if (unit === "day") d.setUTCDate(d.getUTCDate() + 1);
  else if (unit === "week") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

export function fillGaps(
  rows: BucketCount[],
  unit: BucketUnit,
  until?: Date,
): BucketCount[] {
  if (rows.length === 0) return rows;

  const byTime = new Map(rows.map((r) => [r.date.getTime(), r.count]));
  const end = Math.max(
    rows[rows.length - 1].date.getTime(),
    until?.getTime() ?? 0,
  );
  const filled: BucketCount[] = [];

  let cursor = new Date(rows[0].date);
  let guard = 0;
  while (cursor.getTime() <= end && guard++ < 100_000) {
    filled.push({
      date: new Date(cursor),
      count: byTime.get(cursor.getTime()) ?? 0,
    });
    cursor = nextBucket(cursor, unit);
  }
  return filled;
}

export function rebucket(
  daily: readonly BucketCount[],
  unit: BucketUnit,
  until: Date,
): BucketCount[] {
  const counts = new Map<number, number>();
  for (const { date, count } of daily) {
    const start = bucketStart(date, unit).getTime();
    counts.set(start, (counts.get(start) ?? 0) + count);
  }
  const rows = [...counts]
    .sort(([a], [b]) => a - b)
    .map(([time, count]) => ({ date: new Date(time), count }));
  return fillGaps(rows, unit, until);
}

export interface PeriodCount {
  current: number;
  previous: number;
}

export function periodCount(
  daily: readonly BucketCount[],
  days: number,
  now: Date,
): PeriodCount {
  const daysAgo = (count: number) => {
    const start = bucketStart(now, "day");
    start.setUTCDate(start.getUTCDate() - count);
    return start;
  };
  const from = daysAgo(days - 1);
  const before = daysAgo(days * 2 - 1);
  const sum = (keep: (date: Date) => boolean) =>
    daily.reduce((total, row) => total + (keep(row.date) ? row.count : 0), 0);
  return {
    current: sum((date) => date >= from),
    previous: sum((date) => date >= before && date < from),
  };
}
