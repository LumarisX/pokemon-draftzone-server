import { setupSteps, SetupInput } from "./leagues-home.setup";

const future = new Date("2027-01-01T00:00:00Z");

function setup(overrides: Partial<SetupInput> = {}): SetupInput {
  return {
    phase: "setup",
    hasTierList: true,
    pendingSignUps: 0,
    poolCount: 1,
    unscheduledPools: 0,
    unassignedTeams: 0,
    matchupCount: 0,
    playedCount: 0,
    seasonStart: null,
    ...overrides,
  };
}

describe("setupSteps", () => {
  it("asks for a tier list and open sign-ups during setup", () => {
    expect(setupSteps(setup({ hasTierList: false }))).toEqual([
      { id: "tier-list" },
      { id: "open-signups" },
    ]);
  });

  it("asks for a pool before anything else in sign-ups", () => {
    expect(
      setupSteps(setup({ phase: "signups", poolCount: 0, unassignedTeams: 3 })),
    ).toEqual([{ id: "pool" }]);
  });

  it("counts unassigned teams and unscheduled pools in sign-ups", () => {
    expect(
      setupSteps(
        setup({ phase: "signups", unassignedTeams: 3, unscheduledPools: 2 }),
      ),
    ).toEqual([
      { id: "unassigned", count: 3 },
      { id: "draft-window", count: 2 },
    ]);
  });

  it("offers Lock Roster once nothing blocks it", () => {
    expect(setupSteps(setup({ phase: "signups" }))).toEqual([
      { id: "lock-roster" },
    ]);
    expect(
      setupSteps(setup({ phase: "signups", pendingSignUps: 2 })),
    ).toEqual([]);
    expect(
      setupSteps(setup({ phase: "signups", unscheduledPools: 1 })),
    ).toEqual([{ id: "draft-window", count: 1 }, { id: "lock-roster" }]);
  });

  it("asks for draft windows and the schedule once the roster is locked", () => {
    expect(
      setupSteps(setup({ phase: "roster-locked", unscheduledPools: 1 })),
    ).toEqual([{ id: "draft-window", count: 1 }, { id: "schedule" }]);
  });

  it("asks for the schedule and season start during the draft", () => {
    expect(setupSteps(setup({ phase: "drafting" }))).toEqual([
      { id: "schedule" },
      { id: "season-start" },
    ]);
    expect(
      setupSteps(setup({ phase: "drafting", matchupCount: 4, seasonStart: future })),
    ).toEqual([]);
  });

  it("asks to close out once every match is played", () => {
    expect(
      setupSteps(setup({ phase: "matches", matchupCount: 4, playedCount: 4 })),
    ).toEqual([{ id: "complete" }]);
    expect(
      setupSteps(setup({ phase: "matches", matchupCount: 4, playedCount: 3 })),
    ).toEqual([]);
    expect(setupSteps(setup({ phase: "completed" }))).toEqual([]);
  });
});
