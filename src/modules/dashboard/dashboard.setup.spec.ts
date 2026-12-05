import { lifecycle, LifecycleInput, setupSteps, SetupInput } from "./dashboard.setup";

const NOW = new Date("2026-12-05T12:00:00Z").getTime();
const past = new Date(NOW - 1000);
const future = new Date(NOW + 1000);

function life(overrides: Partial<LifecycleInput> = {}): LifecycleInput {
  return {
    completedAt: null,
    seasonStart: null,
    seasonEnd: null,
    draftStart: null,
    signUpAccess: "closed",
    anyPoolStarted: false,
    applicationCount: 0,
    ...overrides,
  };
}

function setup(overrides: Partial<SetupInput> = {}): SetupInput {
  return {
    lifecycle: "setup",
    completed: false,
    hasTierList: true,
    poolCount: 1,
    unscheduledPools: 0,
    unassignedTeams: 0,
    matchupCount: 0,
    playedCount: 0,
    seasonStart: null,
    ...overrides,
  };
}

describe("lifecycle", () => {
  it("is setup while sign-ups are closed and nobody applied", () => {
    expect(lifecycle(life(), NOW)).toBe("setup");
  });

  it("is signups once access opens or someone applied", () => {
    expect(lifecycle(life({ signUpAccess: "open" }), NOW)).toBe("signups");
    expect(lifecycle(life({ applicationCount: 2 }), NOW)).toBe("signups");
  });

  it("is draft once a pool started or the draft date passed", () => {
    expect(lifecycle(life({ anyPoolStarted: true }), NOW)).toBe("draft");
    expect(lifecycle(life({ draftStart: past }), NOW)).toBe("draft");
    expect(lifecycle(life({ draftStart: future }), NOW)).toBe("setup");
  });

  it("is season from the season start and complete after its end", () => {
    expect(lifecycle(life({ seasonStart: past }), NOW)).toBe("season");
    expect(lifecycle(life({ seasonStart: past, seasonEnd: past }), NOW)).toBe(
      "complete",
    );
    expect(lifecycle(life({ completedAt: past }), NOW)).toBe("complete");
  });
});

describe("setupSteps", () => {
  it("asks for a tier list and open sign-ups during setup", () => {
    expect(setupSteps(setup({ hasTierList: false }))).toEqual([
      { id: "tier-list" },
      { id: "open-signups" },
    ]);
  });

  it("asks for a pool before anything else in sign-ups", () => {
    expect(
      setupSteps(setup({ lifecycle: "signups", poolCount: 0, unassignedTeams: 3 })),
    ).toEqual([{ id: "pool" }]);
  });

  it("counts unassigned teams and unscheduled pools in sign-ups", () => {
    expect(
      setupSteps(
        setup({ lifecycle: "signups", unassignedTeams: 3, unscheduledPools: 2 }),
      ),
    ).toEqual([
      { id: "unassigned", count: 3 },
      { id: "draft-window", count: 2 },
    ]);
  });

  it("asks for the schedule and season start during the draft", () => {
    expect(setupSteps(setup({ lifecycle: "draft" }))).toEqual([
      { id: "schedule" },
      { id: "season-start" },
    ]);
    expect(
      setupSteps(setup({ lifecycle: "draft", matchupCount: 4, seasonStart: future })),
    ).toEqual([]);
  });

  it("asks to close out once every match is played", () => {
    expect(
      setupSteps(setup({ lifecycle: "season", matchupCount: 4, playedCount: 4 })),
    ).toEqual([{ id: "complete" }]);
    expect(
      setupSteps(setup({ lifecycle: "season", matchupCount: 4, playedCount: 3 })),
    ).toEqual([]);
    expect(
      setupSteps(setup({ lifecycle: "complete", completed: true })),
    ).toEqual([]);
  });
});
