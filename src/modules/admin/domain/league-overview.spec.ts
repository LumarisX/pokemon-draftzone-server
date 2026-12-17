import {
  attentionFor,
  funnelOf,
  furthestStep,
  isActive,
  LeagueFacts,
  phaseCounts,
  sizeCounts,
  summaryOf,
  topValues,
  TournamentFacts,
} from "./league-overview";

const NOW = new Date("2026-12-17T12:00:00Z");

const ago = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function tournament(overrides: Partial<TournamentFacts> = {}): TournamentFacts {
  return {
    slug: "t",
    name: "T",
    leagueId: "l1",
    createdAt: ago(60),
    phase: "setup",
    completed: false,
    visibility: "public",
    advertised: false,
    format: null,
    ruleset: null,
    maxTeams: null,
    teams: 0,
    droppedTeams: 0,
    applications: 0,
    pendingApplications: 0,
    oldestPendingAt: null,
    lastApplicationAt: null,
    pools: 0,
    livePools: 0,
    startedPools: 0,
    lastPoolChangeAt: null,
    lastPickAt: null,
    matches: 0,
    playedMatches: 0,
    lateMatches: 0,
    lastPlayedAt: null,
    lastLogAt: null,
    ...overrides,
  };
}

function league(id: string, owner: string): LeagueFacts {
  return {
    id,
    slug: id,
    name: id,
    owner,
    organizers: [],
    createdAt: ago(90),
  };
}

const keys = (facts: TournamentFacts) =>
  attentionFor(facts, NOW).map(({ key }) => key);

describe("attentionFor", () => {
  it("flags a setup nobody has touched for two weeks", () => {
    expect(keys(tournament({ createdAt: ago(13) }))).toEqual([]);
    expect(attentionFor(tournament({ createdAt: ago(14) }), NOW)).toEqual([
      { key: "setup-idle", days: 14, count: null },
    ]);
    expect(keys(tournament({ lastLogAt: ago(1) }))).toEqual([]);
  });

  it("flags sign-ups left waiting, by the oldest one", () => {
    const facts = tournament({
      phase: "signups",
      pendingApplications: 3,
      oldestPendingAt: ago(9),
      lastApplicationAt: ago(1),
    });
    expect(attentionFor(facts, NOW)).toEqual([
      { key: "applicants-waiting", days: 9, count: 3 },
    ]);
    expect(keys({ ...facts, oldestPendingAt: ago(6) })).toEqual([]);
  });

  it("flags a live pool by its last pick, not by timer changes", () => {
    const facts = tournament({
      phase: "drafting",
      livePools: 1,
      startedPools: 1,
      lastPickAt: ago(4),
      lastPoolChangeAt: ago(0),
    });
    expect(keys(facts)).toEqual(["draft-stuck"]);
    expect(keys({ ...facts, lastPickAt: ago(2) })).toEqual([]);
    expect(keys({ ...facts, livePools: 0 })).toEqual([]);
  });

  it("flags a season only when matches are late and results stopped", () => {
    const facts = tournament({
      phase: "matches",
      matches: 20,
      playedMatches: 8,
      lateMatches: 4,
      lastPlayedAt: ago(15),
    });
    expect(attentionFor(facts, NOW)).toEqual([
      { key: "season-stalled", days: 15, count: 4 },
    ]);
    expect(keys({ ...facts, lastPlayedAt: ago(5) })).toEqual([]);
    expect(keys({ ...facts, lateMatches: 0 })).toEqual([]);
  });

  it("flags a finished schedule that was never completed", () => {
    const facts = tournament({
      phase: "matches",
      matches: 20,
      playedMatches: 20,
      lastPlayedAt: ago(8),
    });
    expect(keys(facts)).toEqual(["not-closed"]);
    expect(keys({ ...facts, completed: true })).toEqual([]);
  });

  it("falls back to quiet when nothing more specific applies", () => {
    expect(
      keys(tournament({ phase: "signups", lastApplicationAt: ago(31) })),
    ).toEqual(["quiet"]);
  });
});

describe("funnelOf", () => {
  it("counts every step a tournament passed and where the quiet ones stopped", () => {
    const rows = funnelOf(
      [
        tournament(),
        tournament({ createdAt: ago(2) }),
        tournament({ phase: "signups", lastLogAt: ago(1) }),
        tournament({ phase: "matches", playedMatches: 1, lastPlayedAt: ago(40) }),
        tournament({ phase: "completed", completed: true }),
      ],
      NOW,
    );
    expect(rows).toEqual([
      { step: "created", reached: 5, quiet: 1 },
      { step: "signups", reached: 3, quiet: 0 },
      { step: "drafted", reached: 2, quiet: 0 },
      { step: "played", reached: 2, quiet: 1 },
      { step: "completed", reached: 1, quiet: 0 },
    ]);
  });

  it("reads a started pool as drafted whatever the phase says", () => {
    expect(furthestStep(tournament({ startedPools: 1 }))).toBe("drafted");
  });
});

describe("summaryOf", () => {
  it("counts hosts, returning hosts and empty leagues", () => {
    const leagues = [league("l1", "a"), league("l2", "b"), league("l3", "c")];
    const rows = [
      tournament({ leagueId: "l1", phase: "completed", completed: true, teams: 8 }),
      tournament({
        leagueId: "l1",
        phase: "drafting",
        lastPickAt: ago(1),
        teams: 10,
        droppedTeams: 2,
      }),
      tournament({ leagueId: "l2" }),
    ];
    expect(isActive(rows[1], NOW)).toBe(true);
    expect(summaryOf(leagues, rows, NOW)).toEqual({
      leagues: 3,
      emptyLeagues: 1,
      tournaments: 3,
      activeTournaments: 1,
      completedTournaments: 1,
      hosts: 2,
      activeHosts: 1,
      returningHosts: 1,
      teams: 18,
      droppedTeams: 2,
    });
  });
});

describe("breakdowns", () => {
  it("puts each tournament in one phase", () => {
    const counts = phaseCounts([
      tournament(),
      tournament({ phase: "matches", completed: true }),
    ]);
    expect(counts.filter(({ count }) => count)).toEqual([
      { label: "Setup", count: 1 },
      { label: "Completed", count: 1 },
    ]);
  });

  it("sizes only tournaments that reached a draft", () => {
    const counts = sizeCounts([
      tournament({ teams: 5 }),
      tournament({ phase: "drafting", teams: 7 }),
      tournament({ phase: "matches", teams: 8 }),
      tournament({ phase: "matches", teams: 40 }),
    ]);
    expect(counts.map(({ count }) => count)).toEqual([1, 1, 0, 0, 1]);
  });

  it("folds the long tail into Other", () => {
    expect(topValues(["a", "a", "b", "c", "c", null, "d"], 3)).toEqual([
      { label: "a", count: 2 },
      { label: "c", count: 2 },
      { label: "Other", count: 2 },
    ]);
  });
});
