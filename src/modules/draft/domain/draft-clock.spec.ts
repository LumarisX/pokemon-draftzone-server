import {
  DEFAULT_PAUSE_HOURS,
  describeTurnLength,
  draftClockRules,
  mergeDraftClock,
  pauseHoursRule,
  teamPauseWindow,
  MIN_TURN_SECONDS,
  turnLengthSeconds,
} from "./draft-clock";

describe("turnLengthSeconds", () => {
  it("gives the full timer with no skips", () => {
    expect(turnLengthSeconds(3600, 0, "half")).toBe(3600);
  });

  it("halves the turn per skip", () => {
    expect(turnLengthSeconds(3600, 1, "half")).toBe(1800);
    expect(turnLengthSeconds(3600, 2, "half")).toBe(900);
  });

  it("takes a quarter off per skip", () => {
    expect(turnLengthSeconds(3600, 1, "three-quarters")).toBe(2700);
    expect(turnLengthSeconds(3600, 2, "three-quarters")).toBe(2025);
  });

  it("never shortens the turn with no penalty", () => {
    expect(turnLengthSeconds(3600, 5, "none")).toBe(3600);
  });

  it("never goes under a minute", () => {
    expect(turnLengthSeconds(120, 3, "half")).toBe(MIN_TURN_SECONDS);
    expect(turnLengthSeconds(30, 0, "none")).toBe(MIN_TURN_SECONDS);
    expect(turnLengthSeconds(undefined, 0, "half")).toBe(MIN_TURN_SECONDS);
  });
});

describe("draftClockRules", () => {
  it("defaults to halving with no wear-off", () => {
    expect(draftClockRules(undefined)).toEqual({
      skipPenalty: "half",
      penaltyWearsOff: false,
      pauseHours: DEFAULT_PAUSE_HOURS,
    });
  });

  it("keeps what is stored", () => {
    expect(
      draftClockRules({ skipPenalty: "none", penaltyWearsOff: true }),
    ).toEqual({
      skipPenalty: "none",
      penaltyWearsOff: true,
      pauseHours: DEFAULT_PAUSE_HOURS,
    });
  });
});

describe("pauseHoursRule", () => {
  it("drops a bad time or zone", () => {
    expect(
      pauseHoursRule({ mode: "fixed", start: "25:00", timezone: "Nowhere" }),
    ).toEqual({ ...DEFAULT_PAUSE_HOURS, mode: "fixed" });
  });
});

describe("mergeDraftClock", () => {
  const current = draftClockRules({
    pauseHours: {
      mode: "fixed",
      start: "23:00",
      end: "07:00",
      timezone: "America/Chicago",
    },
  });

  it("keeps pause hours the change leaves out", () => {
    expect(mergeDraftClock(current, { skipPenalty: "none" }).pauseHours).toEqual(
      current.pauseHours,
    );
  });

  it("drops the fixed zone when pauses become per coach", () => {
    expect(
      mergeDraftClock(current, {
        pauseHours: {
          mode: "per-coach",
          start: "23:00",
          end: "07:00",
          timezone: "America/Chicago",
        },
      }).pauseHours,
    ).toEqual({ mode: "per-coach", start: "23:00", end: "07:00" });
  });
});

describe("teamPauseWindow", () => {
  const base = { start: "23:00", end: "07:00" };

  it("is off when pause hours are off", () => {
    expect(teamPauseWindow({ ...base, mode: "off" }, "UTC")).toBeNull();
  });

  it("uses the tournament zone when fixed", () => {
    expect(
      teamPauseWindow(
        { ...base, mode: "fixed", timezone: "America/Chicago" },
        "Asia/Tokyo",
      ),
    ).toEqual({ ...base, timeZone: "America/Chicago" });
  });

  it("uses the team's zone per coach", () => {
    expect(teamPauseWindow({ ...base, mode: "per-coach" }, "Asia/Tokyo")).toEqual(
      { ...base, timeZone: "Asia/Tokyo" },
    );
  });

  it("has no pauses for a team without a valid zone", () => {
    expect(teamPauseWindow({ ...base, mode: "per-coach" }, undefined)).toBeNull();
  });
});

describe("describeTurnLength", () => {
  it.each([
    [60, "1 minute"],
    [1800, "30 minutes"],
    [3600, "1 hour"],
    [5400, "1 hour 30 minutes"],
    [7260, "2 hours 1 minute"],
  ])("describes %i seconds as %s", (seconds, text) => {
    expect(describeTurnLength(seconds)).toBe(text);
  });
});
