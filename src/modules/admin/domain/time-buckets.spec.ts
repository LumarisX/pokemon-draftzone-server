import { bucketStart, fillGaps, periodCount, rebucket } from "./time-buckets";

const day = (value: string) => new Date(`${value}T00:00:00Z`);

describe("bucketStart", () => {
  it("starts weeks on Sunday, like the database does", () => {
    expect(bucketStart(new Date("2026-12-17T15:00:00Z"), "week")).toEqual(
      day("2026-12-13"),
    );
    expect(bucketStart(day("2026-12-13"), "week")).toEqual(day("2026-12-13"));
    expect(bucketStart(day("2026-12-17"), "month")).toEqual(day("2026-12-01"));
  });
});

describe("fillGaps", () => {
  it("adds the empty buckets up to the given end", () => {
    const rows = [{ date: day("2026-12-14"), count: 2 }];
    expect(fillGaps(rows, "day")).toEqual(rows);
    expect(
      fillGaps(rows, "day", new Date("2026-12-16T09:00:00Z")).map(
        ({ count }) => count,
      ),
    ).toEqual([2, 0, 0]);
    expect(fillGaps([], "day", day("2026-12-16"))).toEqual([]);
  });
});

describe("rebucket", () => {
  it("sums days into weeks and runs to today", () => {
    expect(
      rebucket(
        [
          { date: day("2026-11-30"), count: 1 },
          { date: day("2026-12-01"), count: 2 },
          { date: day("2026-12-14"), count: 4 },
        ],
        "week",
        day("2026-12-17"),
      ),
    ).toEqual([
      { date: day("2026-11-29"), count: 3 },
      { date: day("2026-12-06"), count: 0 },
      { date: day("2026-12-13"), count: 4 },
    ]);
  });
});

describe("periodCount", () => {
  it("compares the last days with the same number before them", () => {
    expect(
      periodCount(
        [
          { date: day("2026-12-03"), count: 100 },
          { date: day("2026-12-04"), count: 1 },
          { date: day("2026-12-10"), count: 2 },
          { date: day("2026-12-11"), count: 4 },
          { date: day("2026-12-17"), count: 8 },
        ],
        7,
        new Date("2026-12-17T20:00:00Z"),
      ),
    ).toEqual({ current: 12, previous: 3 });
  });
});
