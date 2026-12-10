import {
  describeTurnLength,
  draftClockRules,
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
    });
  });

  it("keeps what is stored", () => {
    expect(
      draftClockRules({ skipPenalty: "none", penaltyWearsOff: true }),
    ).toEqual({ skipPenalty: "none", penaltyWearsOff: true });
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
