import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { coachBackground, HistoryDrop, HistorySeat } from "./coach-history";

const CURRENT = { tournamentId: "t-now", leagueId: "kanto" };

function seat(
  id: string,
  overrides: {
    leagueId?: string;
    phase?: TournamentPhase;
    completedAt?: string | null;
    dropped?: boolean;
    hasPicks?: boolean;
    outcome?: HistorySeat["team"]["outcome"];
  } = {},
): HistorySeat {
  const leagueId = overrides.leagueId ?? "kanto";
  return {
    tournament: {
      id: `t-${id}`,
      name: `Cup ${id}`,
      slug: `cup-${id}`,
      leagueId,
      leagueSlug: leagueId,
      leagueName: `${leagueId} League`,
      phase: overrides.phase ?? "completed",
      completedAt:
        overrides.completedAt === null
          ? null
          : new Date(overrides.completedAt ?? "2026-06-01T00:00:00.000Z"),
    },
    team: {
      id: `team-${id}`,
      slug: `team-${id}`,
      teamName: `Team ${id}`,
      dropped: overrides.dropped ?? false,
      hasPicks: overrides.hasPicks ?? true,
      outcome:
        overrides.outcome === undefined
          ? { placement: 3, of: 8, champion: false, wins: 4, losses: 3 }
          : overrides.outcome,
    },
  };
}

function drop(
  id: string,
  overrides: Partial<HistoryDrop> = {},
): HistoryDrop {
  return {
    teamId: `team-${id}`,
    tournamentId: `t-${id}`,
    source: "coach",
    phase: "matches",
    reason: "Moved house",
    droppedAt: new Date("2026-05-01T00:00:00.000Z"),
    restored: false,
    ...overrides,
  };
}

const ALL_VISIBLE = new Set(["t-a", "t-b", "t-c", "t-d", "t-e"]);

describe("coachBackground", () => {
  it("calls someone with no seasons new", () => {
    const background = coachBackground([], [], CURRENT, ALL_VISIBLE);
    expect(background.status).toBe("new");
    expect(background.drops).toMatchObject({ count: 0, of: 0, flagged: false });
  });

  it("ignores the tournament being applied to", () => {
    const background = coachBackground(
      [{ ...seat("now"), tournament: { ...seat("now").tournament, id: "t-now" } }],
      [],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.status).toBe("new");
  });

  it("calls someone who only played elsewhere new here, with totals", () => {
    const background = coachBackground(
      [
        seat("a", { leagueId: "johto" }),
        seat("b", {
          leagueId: "hoenn",
          outcome: { placement: 1, of: 10, champion: true, wins: 7, losses: 1 },
        }),
      ],
      [],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.status).toBe("new-here");
    expect(background.elsewhere).toEqual({
      seasons: 2,
      leagues: 2,
      wins: 11,
      losses: 4,
      titles: 1,
      best: { placement: 1, of: 10 },
    });
  });

  it("shows the most recent season here, an unfinished one first", () => {
    const background = coachBackground(
      [
        seat("a", { completedAt: "2026-01-01T00:00:00.000Z" }),
        seat("b", { phase: "matches", completedAt: null, outcome: null }),
      ],
      [],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.status).toBe("returning");
    expect(background.here.seasons).toBe(2);
    expect(background.here.last).toMatchObject({
      tournamentName: "Cup b",
      inProgress: true,
      placement: null,
      record: null,
    });
  });

  it("skips seasons that never reached drafting and drops before drafting", () => {
    const background = coachBackground(
      [
        seat("a", { phase: "signups", completedAt: null, outcome: null }),
        seat("b", { dropped: true, outcome: null }),
      ],
      [drop("b", { phase: "roster-locked" })],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.status).toBe("new");
    expect(background.drops.count).toBe(0);
  });

  it("does not count a drop that was restored", () => {
    const background = coachBackground(
      [seat("a")],
      [
        drop("a", { droppedAt: new Date("2026-05-01T00:00:00.000Z") }),
        drop("a", {
          droppedAt: new Date("2026-05-02T00:00:00.000Z"),
          restored: true,
        }),
      ],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.drops.count).toBe(0);
  });

  it("counts organizer and coach drops alike and flags a pattern", () => {
    const background = coachBackground(
      [seat("a"), seat("b", { leagueId: "johto" }), seat("c"), seat("d")],
      [drop("a"), drop("b", { source: "organizer", phase: "drafting" })],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.drops).toMatchObject({ count: 2, of: 4, flagged: true });
  });

  it("does not flag one drop", () => {
    const background = coachBackground(
      [seat("a")],
      [drop("a")],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.drops).toMatchObject({ count: 1, of: 1, flagged: false });
  });

  it("keeps reasons to this league and hides tournaments the organizer cannot see", () => {
    const background = coachBackground(
      [seat("a"), seat("b", { leagueId: "johto" })],
      [drop("a"), drop("b", { reason: "Private grudge" })],
      CURRENT,
      new Set(["t-a"]),
    );
    const byLeague = new Map(
      background.drops.entries.map((entry) => [entry.leagueName, entry]),
    );
    expect(byLeague.get("kanto League")).toMatchObject({
      tournamentName: "Cup a",
      reason: "Moved house",
      source: "coach",
    });
    expect(byLeague.get("johto League")).toMatchObject({
      tournamentName: null,
      reason: null,
    });
    expect(JSON.stringify(background)).not.toContain("Private grudge");
  });

  it("counts an old dropped team with picks as a drop with no details", () => {
    const background = coachBackground(
      [seat("a", { dropped: true }), seat("b", { dropped: true, hasPicks: false })],
      [],
      CURRENT,
      ALL_VISIBLE,
    );
    expect(background.drops.count).toBe(1);
    expect(background.drops.of).toBe(1);
    expect(background.drops.entries[0]).toMatchObject({
      source: null,
      phase: null,
      droppedAt: null,
    });
  });
});
