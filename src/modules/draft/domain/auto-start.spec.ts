jest.mock("./tier-cost", () => ({ newTeamProblem: jest.fn(() => null) }));

import { autoStartView, autoStartWait } from "./auto-start";
import { newTeamProblem } from "./tier-cost";

const at = new Date("2026-01-10T00:00:00Z");
const tournament = (overrides = {}) =>
  ({
    phase: "roster-locked",
    draftCount: { min: 8, max: 11 },
    autoStart: { drafts: true, rounds: false, roundsEarly: false },
    ...overrides,
  }) as never;
const draft = (overrides = {}) =>
  ({ status: "PRE_DRAFT", draftStart: at, teams: [{}, {}], ...overrides }) as never;

describe("autoStartWait", () => {
  it("is clear when the roster is locked, teams are in and rosters fit", () => {
    expect(autoStartWait(tournament(), draft())).toBeNull();
    expect(autoStartWait(tournament({ phase: "drafting" }), draft())).toBeNull();
  });

  it("names what is in the way", () => {
    expect(autoStartWait(tournament({ phase: "signups" }), draft())).toBe(
      "Lock the roster so the draft can start.",
    );
    expect(autoStartWait(tournament(), draft({ teams: [{}] }))).toBe(
      "This pool needs two teams to start.",
    );
    jest.mocked(newTeamProblem).mockReturnValueOnce("Teams can't afford 8 Pokémon");
    expect(autoStartWait(tournament(), draft())).toBe(
      "Teams can't afford 8 Pokémon. Change the budget or the tier list so the draft can start.",
    );
  });
});

describe("autoStartView", () => {
  it("shows only for a pool that will start by itself", () => {
    expect(autoStartView(tournament(), draft())).toEqual({ at, wait: null });
    expect(autoStartView(tournament(), draft({ draftStart: undefined }))).toBeNull();
    expect(autoStartView(tournament(), draft({ status: "PAUSED" }))).toBeNull();
    expect(
      autoStartView(tournament({ autoStart: { drafts: false } }), draft()),
    ).toBeNull();
  });
});
