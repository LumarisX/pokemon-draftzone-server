import {
  byUrgency,
  CoachInput,
  coachItems,
  HomeItem,
  organizerItems,
  sortItems,
  waitingItem,
  WaitingInput,
} from "./leagues-home.items";

const NOW = new Date("2026-12-05T12:00:00Z").getTime();
const at = (hours: number) => new Date(NOW + hours * 3600 * 1000).toISOString();

function coach(overrides: Partial<CoachInput> = {}): CoachInput {
  return {
    phase: "season",
    onClock: false,
    pickDeadline: null,
    picksUntil: null,
    next: null,
    awaiting: [],
    toApprove: [],
    tradeOffers: 0,
    coachReporting: true,
    grading: null,
    ...overrides,
  };
}

function waiting(overrides: Partial<WaitingInput> = {}): WaitingInput {
  return {
    phase: "season",
    tournamentPhase: null,
    signUpDeadline: null,
    signUpsOpen: false,
    draftStart: null,
    nextRoundDeadline: null,
    ...overrides,
  };
}

const opponent = { name: "Kalos Quagsires", coach: null, logo: null, teamSlug: "kq" };

describe("coachItems", () => {
  it("puts your pick first, with its deadline", () => {
    const items = coachItems(
      coach({ phase: "drafting", onClock: true, pickDeadline: at(1), picksUntil: 0 }),
      NOW,
    );
    expect(items).toEqual([{ kind: "pick", tier: "now", when: at(1) }]);
  });

  it("counts the picks until your turn while drafting", () => {
    const items = coachItems(coach({ phase: "drafting", picksUntil: 3 }), NOW);
    expect(items).toEqual([
      { kind: "picksUntil", tier: "soon", when: null, count: 3 },
    ]);
  });

  it("asks for a score once a match passes, unless coaches can't report", () => {
    const awaiting = [
      { slug: "m1", id: null, round: "Week 1", opponent, when: at(-30), reported: false },
    ];
    expect(coachItems(coach({ awaiting }), NOW)[0]).toMatchObject({
      kind: "reportScore",
      tier: "now",
    });
    expect(coachItems(coach({ awaiting, coachReporting: false }), NOW)).toEqual([]);
  });

  it("says nothing once the score is reported", () => {
    const awaiting = [
      { slug: "m1", id: null, round: "Week 1", opponent, when: at(-30), reported: true },
    ];
    const next = { slug: "m1", id: null, round: "Week 1", opponent, when: at(-30), exactTime: true };
    expect(coachItems(coach({ awaiting, next }), NOW)).toEqual([]);
  });

  it("marks a match soon within three days and waiting after", () => {
    const next = (when: string) => ({
      slug: "m2",
      id: null,
      round: "Week 2",
      opponent,
      when,
      exactTime: true,
    });
    expect(coachItems(coach({ next: next(at(24)) }), NOW)[0].tier).toBe("soon");
    expect(coachItems(coach({ next: next(at(100)) }), NOW)[0].tier).toBe(
      "waiting",
    );
  });

  it("doesn't repeat a match that already awaits its score", () => {
    const items = coachItems(
      coach({
        awaiting: [
          { slug: "m1", id: null, round: "Week 1", opponent, when: at(-30), reported: false },
        ],
        next: { slug: "m1", id: null, round: "Week 1", opponent, when: at(-30), exactTime: true },
      }),
      NOW,
    );
    expect(items.map((item) => item.kind)).toEqual(["reportScore"]);
  });

  it("asks you to grade until every team has a grade", () => {
    expect(
      coachItems(coach({ grading: { graded: 3, total: 16 } }), NOW)[0],
    ).toMatchObject({ kind: "grade", count: 3, total: 16 });
    expect(coachItems(coach({ grading: { graded: 16, total: 16 } }), NOW)).toEqual(
      [],
    );
  });
});

describe("coach answers", () => {
  const entry = {
    slug: "m1",
    id: null,
    round: "Round 1",
    opponent: null,
    when: "2026-12-12T00:00:00Z",
    exactTime: true,
  };

  it("asks for a score's approval instead of announcing that match", () => {
    expect(
      coachItems(coach({ next: entry, toApprove: [entry], tradeOffers: 2 })).map(
        ({ kind, tier, count }) => ({ kind, tier, count }),
      ),
    ).toEqual([
      { kind: "approveScore", tier: "now", count: undefined },
      { kind: "answerTrade", tier: "now", count: 2 },
    ]);
  });
});

describe("organizerItems", () => {
  it("lists approvals as now and setup steps as soon", () => {
    const items = organizerItems({
      pendingSignUps: 2,
      heldReports: 1,
      pendingTrades: 0,
      steps: [{ id: "unassigned", count: 3 }, { id: "schedule" }],
    });
    expect(items).toEqual([
      { kind: "approveSignUps", tier: "now", when: null, count: 2 },
      { kind: "reviewScores", tier: "now", when: null, count: 1 },
      { kind: "setup", tier: "soon", when: null, step: "unassigned", count: 3 },
      { kind: "setup", tier: "soon", when: null, step: "schedule" },
    ]);
  });
});

describe("waitingItem", () => {
  it("waits on sign-ups closing while they are open", () => {
    expect(
      waitingItem(
        waiting({ phase: "upcoming", signUpsOpen: true, signUpDeadline: at(48) }),
        NOW,
      ),
    ).toEqual({ kind: "signUpsClose", tier: "waiting", when: at(48) });
  });

  it("waits on the draft, with no date once it has passed", () => {
    expect(
      waitingItem(waiting({ phase: "upcoming", draftStart: at(48) }), NOW).when,
    ).toBe(at(48));
    expect(
      waitingItem(waiting({ phase: "upcoming", draftStart: at(-1) }), NOW).when,
    ).toBeNull();
  });

  it("waits on the live draft, then the next round deadline", () => {
    expect(waitingItem(waiting({ phase: "drafting" }), NOW)).toMatchObject({
      kind: "draftLive",
      tier: "soon",
    });
    expect(
      waitingItem(
        waiting({ nextRoundDeadline: { round: "Week 3", when: at(72) } }),
        NOW,
      ),
    ).toEqual({ kind: "roundDeadline", tier: "waiting", when: at(72), round: "Week 3" });
    expect(waitingItem(waiting(), NOW).kind).toBe("noMatch");
  });
});

describe("ordering", () => {
  const item = (tier: HomeItem["tier"], when: string | null): HomeItem => ({
    kind: "match",
    tier,
    when,
  });

  it("sorts items by tier, then time", () => {
    const sorted = sortItems([item("waiting", at(1)), item("now", null), item("soon", at(5)), item("soon", at(2))]);
    expect(sorted.map((entry) => [entry.tier, entry.when])).toEqual([
      ["now", null],
      ["soon", at(2)],
      ["soon", at(5)],
      ["waiting", at(1)],
    ]);
  });

  it("sorts rows by their most urgent item", () => {
    const rows = [
      { id: "a", items: [item("waiting", at(1))] },
      { id: "b", items: [item("soon", at(10)), item("waiting", at(1))] },
      { id: "c", items: [item("now", null)] },
      { id: "d", items: [item("soon", at(3))] },
    ];
    expect([...rows].sort(byUrgency).map((row) => row.id)).toEqual([
      "c",
      "d",
      "b",
      "a",
    ]);
  });
});
