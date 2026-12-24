export type Counts = Record<string, number>;

export const REQUEST_BANDS = [50, 100, 200, 400, 800, 1600, 3200, 6400];
export const LOAD_BANDS = [500, 1000, 1500, 2500, 4000, 6000, 10000];
export const TAP_BANDS = [50, 100, 200, 350, 500, 1000];

const OVER = "over";

export function bandOf(ms: number, bands: readonly number[]): string {
  const band = bands.find((limit) => ms <= limit);
  return band === undefined ? OVER : `b${band}`;
}

function rows(counts: Counts, bands: readonly number[]) {
  const last = bands[bands.length - 1];
  return [
    ...bands.map((limit, index) => ({
      from: index ? bands[index - 1] : 0,
      to: limit,
      count: counts[`b${limit}`] ?? 0,
    })),
    { from: last, to: last, count: counts[OVER] ?? 0 },
  ];
}

export function percentile(
  counts: Counts,
  bands: readonly number[],
  share: number,
): number | null {
  const all = rows(counts, bands);
  const total = all.reduce((sum, row) => sum + row.count, 0);
  if (!total) return null;
  let left = total * share;
  for (const row of all) {
    if (row.count && left <= row.count)
      return Math.round(row.from + (row.to - row.from) * (left / row.count));
    left -= row.count;
  }
  return bands[bands.length - 1];
}

export function waitedMs(counts: Counts, bands: readonly number[]): number {
  return rows(counts, bands).reduce(
    (sum, row) => sum + row.count * ((row.from + row.to) / 2),
    0,
  );
}
