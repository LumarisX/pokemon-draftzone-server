import {
  activeSecondsBetween,
  addActive,
  isTimeOfDay,
  isTimeZone,
  pausedUntil,
  pauseWindows,
  wallTimeBefore,
} from "./clock";

const HOUR = 3600;
const night = { start: "23:00", end: "07:00", timeZone: "America/New_York" };

describe("pauseWindows", () => {
  it("finds a nightly window that crosses midnight", () => {
    const windows = pauseWindows(
      night,
      new Date("2026-03-02T12:00:00Z"),
      new Date("2026-03-03T12:00:00Z"),
    );
    expect(windows).toEqual([
      {
        start: new Date("2026-03-03T04:00:00Z"),
        end: new Date("2026-03-03T12:00:00Z"),
      },
    ]);
  });

  it("includes a window already running at the start", () => {
    const windows = pauseWindows(
      night,
      new Date("2026-03-03T06:00:00Z"),
      new Date("2026-03-03T08:00:00Z"),
    );
    expect(windows[0].start).toEqual(new Date("2026-03-03T04:00:00Z"));
  });

  it("finds a window inside one day", () => {
    const windows = pauseWindows(
      { start: "09:00", end: "17:00", timeZone: "UTC" },
      new Date("2026-03-02T00:00:00Z"),
      new Date("2026-03-03T00:00:00Z"),
    );
    expect(windows).toEqual([
      {
        start: new Date("2026-03-02T09:00:00Z"),
        end: new Date("2026-03-02T17:00:00Z"),
      },
    ]);
  });

  it("has no windows when start and end match", () => {
    expect(
      pauseWindows(
        { start: "07:00", end: "07:00", timeZone: "UTC" },
        new Date("2026-03-02T00:00:00Z"),
        new Date("2026-03-04T00:00:00Z"),
      ),
    ).toEqual([]);
  });

  it("follows the spring-forward night (7 hours long)", () => {
    const [window] = pauseWindows(
      night,
      new Date("2026-03-07T12:00:00Z"),
      new Date("2026-03-08T12:00:00Z"),
    );
    expect(window.start).toEqual(new Date("2026-03-08T04:00:00Z"));
    expect(window.end).toEqual(new Date("2026-03-08T11:00:00Z"));
  });

  it("follows the fall-back night (9 hours long)", () => {
    const [window] = pauseWindows(
      night,
      new Date("2026-10-31T12:00:00Z"),
      new Date("2026-11-01T13:00:00Z"),
    );
    expect(window.start).toEqual(new Date("2026-11-01T03:00:00Z"));
    expect(window.end).toEqual(new Date("2026-11-01T12:00:00Z"));
  });
});

describe("addActive", () => {
  it("adds plain time with no pause hours", () => {
    const from = new Date("2026-03-02T12:00:00Z");
    expect(addActive(from, HOUR, null)).toEqual({
      deadline: new Date("2026-03-02T13:00:00Z"),
      pauses: [],
    });
  });

  it("steps over a pause in the turn", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-03T03:00:00Z"),
      2 * HOUR,
      night,
    );
    expect(deadline).toEqual(new Date("2026-03-03T13:00:00Z"));
    expect(pauses).toEqual([
      {
        start: new Date("2026-03-03T04:00:00Z"),
        end: new Date("2026-03-03T12:00:00Z"),
      },
    ]);
  });

  it("starts the clock when a pause ends", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-03T06:00:00Z"),
      HOUR,
      night,
    );
    expect(deadline).toEqual(new Date("2026-03-03T13:00:00Z"));
    expect(pausedUntil(new Date("2026-03-03T06:00:00Z"), pauses)).toEqual(
      new Date("2026-03-03T12:00:00Z"),
    );
  });

  it("steps over several nights", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-02T12:00:00Z"),
      40 * HOUR,
      night,
    );
    expect(pauses).toHaveLength(2);
    expect(deadline).toEqual(new Date("2026-03-04T20:00:00Z"));
  });

  it("steps over a maintenance window with no pause hours", () => {
    const window = {
      start: new Date("2026-03-02T12:30:00Z"),
      end: new Date("2026-03-02T14:30:00Z"),
    };
    const { deadline, pauses } = addActive(
      new Date("2026-03-02T12:00:00Z"),
      HOUR,
      null,
      [window],
    );
    expect(deadline).toEqual(new Date("2026-03-02T15:00:00Z"));
    expect(pauses).toEqual([window]);
  });

  it("does not count a maintenance window twice where it overlaps a night", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-03T03:00:00Z"),
      2 * HOUR,
      night,
      [
        {
          start: new Date("2026-03-03T11:00:00Z"),
          end: new Date("2026-03-03T13:00:00Z"),
        },
      ],
    );
    expect(pauses).toEqual([
      {
        start: new Date("2026-03-03T04:00:00Z"),
        end: new Date("2026-03-03T13:00:00Z"),
      },
    ]);
    expect(deadline).toEqual(new Date("2026-03-03T14:00:00Z"));
  });

  it("ignores a maintenance window after the deadline", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-02T12:00:00Z"),
      HOUR,
      null,
      [
        {
          start: new Date("2026-03-02T18:00:00Z"),
          end: new Date("2026-03-02T19:00:00Z"),
        },
      ],
    );
    expect(deadline).toEqual(new Date("2026-03-02T13:00:00Z"));
    expect(pauses).toEqual([]);
  });

  it("ends right before a pause without counting it", () => {
    const { deadline, pauses } = addActive(
      new Date("2026-03-03T03:00:00Z"),
      HOUR,
      night,
    );
    expect(deadline).toEqual(new Date("2026-03-03T04:00:00Z"));
    expect(pauses).toEqual([]);
  });
});

describe("activeSecondsBetween", () => {
  const pauses = [
    {
      start: new Date("2026-03-03T04:00:00Z"),
      end: new Date("2026-03-03T12:00:00Z"),
    },
  ];

  it("leaves the pause out", () => {
    expect(
      activeSecondsBetween(
        new Date("2026-03-03T03:00:00Z"),
        new Date("2026-03-03T13:00:00Z"),
        pauses,
      ),
    ).toBe(2 * HOUR);
  });

  it("counts nothing during a pause", () => {
    expect(
      activeSecondsBetween(
        new Date("2026-03-03T05:00:00Z"),
        new Date("2026-03-03T12:00:00Z"),
        pauses,
      ),
    ).toBe(0);
  });

  it("is zero when the end is past", () => {
    expect(
      activeSecondsBetween(
        new Date("2026-03-03T05:00:00Z"),
        new Date("2026-03-03T04:00:00Z"),
        [],
      ),
    ).toBe(0);
  });
});

describe("wallTimeBefore", () => {
  it("steps back over a pause", () => {
    const pauses = [
      {
        start: new Date("2026-03-03T04:00:00Z"),
        end: new Date("2026-03-03T12:00:00Z"),
      },
    ];
    expect(
      wallTimeBefore(new Date("2026-03-03T12:30:00Z"), HOUR, pauses),
    ).toEqual(new Date("2026-03-03T03:30:00Z"));
  });

  it("is plain subtraction with no pauses", () => {
    expect(
      wallTimeBefore(new Date("2026-03-03T12:00:00Z"), HOUR, []),
    ).toEqual(new Date("2026-03-03T11:00:00Z"));
  });
});

describe("validation", () => {
  it("accepts 24-hour times only", () => {
    expect(isTimeOfDay("23:59")).toBe(true);
    expect(isTimeOfDay("24:00")).toBe(false);
    expect(isTimeOfDay("7:00")).toBe(false);
  });

  it("accepts IANA zones only", () => {
    expect(isTimeZone("America/Chicago")).toBe(true);
    expect(isTimeZone("Not/AZone")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});
