import {
  DEFAULT_TURN_SECONDS,
  bankChangeProblem,
  bankRule,
  bankTurnSeconds,
  clockIsOff,
  isTurnHeld,
  DEFAULT_BANK,
  DEFAULT_PAUSE_HOURS,
  settleBank,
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
    expect(turnLengthSeconds(undefined, 0, "half")).toBe(DEFAULT_TURN_SECONDS);
  });
});

describe("draftClockRules", () => {
  it("defaults to halving with no wear-off", () => {
    expect(draftClockRules(undefined)).toEqual({
      mode: "turn",
      onTimeout: "skip",
      skipPenalty: "half",
      penaltyWearsOff: false,
      pauseHours: DEFAULT_PAUSE_HOURS,
      bank: DEFAULT_BANK,
    });
  });

  it("keeps what is stored", () => {
    expect(
      draftClockRules({ skipPenalty: "none", penaltyWearsOff: true }),
    ).toEqual({
      mode: "turn",
      onTimeout: "skip",
      skipPenalty: "none",
      penaltyWearsOff: true,
      pauseHours: DEFAULT_PAUSE_HOURS,
      bank: DEFAULT_BANK,
    });
    expect(draftClockRules({ mode: "none", onTimeout: "wait" })).toMatchObject({
      mode: "none",
      onTimeout: "wait",
    });
  });
});

describe("clockIsOff", () => {
  it("is off for the whole tournament or for one pool", () => {
    expect(clockIsOff({ mode: "none" }, { noTimer: false })).toBe(true);
    expect(clockIsOff({ mode: "turn" }, { noTimer: true })).toBe(true);
    expect(clockIsOff({ mode: "bank" }, {})).toBe(false);
  });
});

describe("isTurnHeld", () => {
  it("holds only for the deadline that ran out", () => {
    const skipTime = new Date(1000);
    expect(isTurnHeld({ skipTime })).toBe(false);
    expect(isTurnHeld({ skipTime, timeUpFor: new Date(1000) })).toBe(true);
    expect(isTurnHeld({ skipTime: new Date(5000), timeUpFor: skipTime })).toBe(false);
    expect(isTurnHeld({ timeUpFor: skipTime })).toBe(false);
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

describe("bankRule", () => {
  it("keeps a valid bank", () => {
    expect(
      bankRule({ start: 7200, perPick: 1200, max: 14400, turnLimit: 3600 }),
    ).toEqual({ start: 7200, perPick: 1200, max: 14400, turnLimit: 3600 });
  });

  it("drops values under the floor and a cap under the start", () => {
    expect(bankRule({ start: 10, perPick: -5, max: 30, turnLimit: 20 })).toEqual(
      DEFAULT_BANK,
    );
    expect(bankRule({ start: 7200, max: 3600 })).toEqual({
      start: 7200,
      perPick: 0,
    });
  });
});

describe("mergeDraftClock bank", () => {
  const current = draftClockRules({
    mode: "bank",
    bank: { start: 3600, perPick: 600, max: 7200, turnLimit: 1800 },
  });

  it("keeps bank values the change leaves out", () => {
    expect(mergeDraftClock(current, { bank: { perPick: 900 } }).bank).toEqual({
      start: 3600,
      perPick: 900,
      max: 7200,
      turnLimit: 1800,
    });
  });

  it("clears the cap and the turn limit with null", () => {
    expect(
      mergeDraftClock(current, { bank: { max: null, turnLimit: null } }).bank,
    ).toEqual({ start: 3600, perPick: 600 });
  });

  it("keeps the mode unless changed", () => {
    expect(mergeDraftClock(current, { skipPenalty: "none" }).mode).toBe("bank");
    expect(mergeDraftClock(current, { mode: "turn" }).mode).toBe("turn");
  });

  it("keeps what happens on a timeout unless changed", () => {
    const waiting = mergeDraftClock(current, { onTimeout: "wait" });
    expect(waiting.onTimeout).toBe("wait");
    expect(mergeDraftClock(waiting, { mode: "turn" }).onTimeout).toBe("wait");
  });
});

describe("bankChangeProblem", () => {
  const current = bankRule({ start: 3600, perPick: 0, max: 7200 });

  it("rejects a cap under the start", () => {
    expect(bankChangeProblem(current, { max: 1800 })).not.toBeNull();
    expect(bankChangeProblem(current, { start: 9000 })).not.toBeNull();
  });

  it("accepts a valid change or a cleared cap", () => {
    expect(bankChangeProblem(current, { max: 3600 })).toBeNull();
    expect(bankChangeProblem(current, { start: 9000, max: null })).toBeNull();
  });
});

describe("bankTurnSeconds", () => {
  it("gives the whole bank with no turn limit", () => {
    expect(bankTurnSeconds(43200, { start: 3600, perPick: 0 })).toBe(43200);
  });

  it("stops at the turn limit", () => {
    expect(
      bankTurnSeconds(43200, { start: 3600, perPick: 0, turnLimit: 21600 }),
    ).toBe(21600);
  });

  it("never goes under a minute", () => {
    expect(bankTurnSeconds(0, { start: 3600, perPick: 0 })).toBe(
      MIN_TURN_SECONDS,
    );
  });
});

describe("settleBank", () => {
  const rules = { start: 3600, perPick: 1200, max: 7200 };

  it("charges the time used", () => {
    expect(settleBank(3600, 600, rules, false)).toBe(3000);
  });

  it("never banks the one-minute floor", () => {
    expect(settleBank(30, 50, rules, false)).toBe(0);
    expect(settleBank(0, 40, rules, false)).toBe(0);
  });

  it("tops up after the charge, up to the cap", () => {
    expect(settleBank(3600, 0, rules, true)).toBe(4800);
    expect(settleBank(7000, 0, rules, true)).toBe(7200);
  });

  it("never takes time away from a bank already over the cap", () => {
    expect(settleBank(9000, 600, rules, true)).toBe(8400);
  });

  it("keeps the rest after a turn-limit skip", () => {
    expect(
      settleBank(43200, 21600, { start: 3600, perPick: 0, turnLimit: 21600 }, false),
    ).toBe(21600);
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
