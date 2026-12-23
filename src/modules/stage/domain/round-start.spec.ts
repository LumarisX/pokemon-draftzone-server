import {
  mayStartRound,
  nextRoundStart,
  RoundStartMatch,
  RoundStartTournament,
} from "./round-start";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const NOW = day(10);

const tournament = (
  overrides: Partial<RoundStartTournament> = {},
): RoundStartTournament => ({
  phase: "matches",
  seasonStart: day(1),
  rounds: [
    { _id: "r1", name: "Round 1", matchDeadline: day(8) },
    { _id: "r2", name: "Round 2", matchDeadline: day(15) },
    { _id: "r3", name: "Round 3" },
  ],
  currentRoundIndex: 0,
  autoStart: { rounds: true, roundsEarly: false },
  ...overrides,
});

const match = (
  id: string,
  round: string,
  overrides: Partial<RoundStartMatch> = {},
): RoundStartMatch => ({
  id,
  round,
  hidden: false,
  pending: false,
  winner: null,
  advances: null,
  side1: { slot: { type: "seed" }, team: "a" },
  side2: { slot: { type: "seed" }, team: "b" },
  ...overrides,
});

const matches = [match("m1", "r1"), match("m2", "r2"), match("m3", "r3")];

describe("nextRoundStart", () => {
  it("starts Round 1 when the season starts", () => {
    const before = tournament({ currentRoundIndex: -1, seasonStart: day(12) });
    expect(nextRoundStart(before, matches, NOW)).toMatchObject({
      index: 0,
      at: day(12),
      wait: null,
      due: false,
    });
    expect(nextRoundStart(before, matches, day(12))?.due).toBe(true);
  });

  it("starts the next round at the live round's deadline, late matches or not", () => {
    expect(nextRoundStart(tournament(), matches, day(7))?.due).toBe(false);
    expect(nextRoundStart(tournament(), matches, NOW)).toMatchObject({
      index: 1,
      due: true,
    });
  });

  it("waits for a manual start without a date to go by", () => {
    expect(
      nextRoundStart(
        tournament({ currentRoundIndex: -1, seasonStart: null }),
        matches,
        NOW,
      ),
    ).toMatchObject({
      due: false,
      wait: "The season has no start date, so start Round 1 yourself.",
    });
    const rounds = [
      { _id: "r1", name: "Round 1" },
      { _id: "r2", name: "Round 2" },
    ];
    expect(nextRoundStart(tournament({ rounds }), matches, NOW)).toMatchObject({
      due: false,
      wait: "Round 1 has no match deadline, so start Round 2 yourself.",
    });
  });

  it("holds until every draft is done", () => {
    expect(
      nextRoundStart(tournament({ phase: "drafting" }), matches, NOW),
    ).toMatchObject({ due: false, wait: "Round 2 starts once every draft is done." });
  });

  it("holds a round whose teams aren't known, but not one with a walkover", () => {
    const bracket = [
      match("m1", "r1"),
      match("m2", "r2", {
        side2: { slot: { type: "winner", matchId: "m1" }, team: null },
      }),
    ];
    expect(nextRoundStart(tournament(), bracket, NOW)).toMatchObject({
      due: false,
      wait: "Round 2 is waiting for all of its teams.",
    });
    bracket[0] = match("m1", "r1", { advances: "none" });
    expect(nextRoundStart(tournament(), bracket, NOW)?.due).toBe(true);
  });

  it("holds a round whose matches are all hidden or missing", () => {
    const hidden = [match("m1", "r1"), match("m2", "r2", { hidden: true })];
    expect(nextRoundStart(tournament(), hidden, NOW)).toMatchObject({
      due: false,
      wait: "Round 2 has no matches coaches can see yet.",
    });
  });

  it("never undoes a live round an organizer set after the deadline", () => {
    const set = { liveRoundSet: { at: day(9), back: true } };
    expect(nextRoundStart(tournament(set), matches, NOW)).toMatchObject({
      due: false,
      wait: "The live round was set by hand, so start Round 2 yourself.",
    });
    const moved = tournament({
      ...set,
      rounds: [
        { _id: "r1", name: "Round 1", matchDeadline: day(11) },
        { _id: "r2", name: "Round 2" },
      ],
    });
    expect(nextRoundStart(moved, matches, day(11))?.due).toBe(true);
  });

  describe("starting early", () => {
    const early = (overrides: Partial<RoundStartTournament> = {}) =>
      tournament({
        autoStart: { rounds: true, roundsEarly: true },
        ...overrides,
      });
    const played = [
      match("m1", "r1", { winner: "side1" }),
      match("m2", "r2"),
    ];

    it("starts once every live result is approved", () => {
      expect(nextRoundStart(early(), played, day(5))?.due).toBe(true);
      expect(nextRoundStart(tournament(), played, day(5))?.due).toBe(false);
      expect(
        nextRoundStart(early(), [...played, match("m9", "r1")], day(5))?.due,
      ).toBe(false);
    });

    it("doesn't count a result still waiting for approval", () => {
      const pending = [{ ...played[0], pending: true }, played[1]];
      expect(nextRoundStart(early(), pending, day(5))?.due).toBe(false);
    });

    it("doesn't skip past a live round with no matches", () => {
      expect(nextRoundStart(early(), [played[1]], day(5))?.due).toBe(false);
    });

    it("stays put after an organizer steps back", () => {
      const back = early({ liveRoundSet: { at: day(4), back: true } });
      expect(nextRoundStart(back, played, day(5))).toMatchObject({
        due: false,
        at: day(8),
      });
    });

    it("doesn't start Round 1 before the season does", () => {
      const before = early({ currentRoundIndex: -1, seasonStart: day(12) });
      expect(nextRoundStart(before, played, NOW)?.due).toBe(false);
    });
  });

  it("has nothing after the last round or once the tournament is over", () => {
    expect(nextRoundStart(tournament({ currentRoundIndex: 2 }), matches, NOW)).toBeNull();
    expect(nextRoundStart(tournament({ phase: "completed" }), matches, NOW)).toBeNull();
  });
});

describe("mayStartRound", () => {
  it("rules out tournaments that can't be due without reading their matches", () => {
    expect(mayStartRound(tournament(), NOW)).toBe(true);
    expect(mayStartRound(tournament(), day(7))).toBe(false);
    expect(mayStartRound(tournament({ phase: "drafting" }), NOW)).toBe(false);
    expect(
      mayStartRound(tournament({ autoStart: { rounds: false, roundsEarly: true } }), NOW),
    ).toBe(false);
    expect(
      mayStartRound(tournament({ autoStart: { rounds: true, roundsEarly: true } }), day(5)),
    ).toBe(true);
  });
});
