import { UserService } from "@modules/user/user.service";
import { AdminLeagueRepository } from "./admin-league.repository";
import { AdminLeagueService } from "./admin-league.service";
import { LeagueFacts, TournamentFacts } from "./domain/league-overview";

const recent = () => new Date(Date.now() - 60_000);

function league(overrides: Partial<LeagueFacts>): LeagueFacts {
  return {
    id: "l1",
    slug: "kanto",
    name: "Kanto",
    owner: "owner",
    organizers: [],
    createdAt: recent(),
    ...overrides,
  };
}

function tournament(overrides: Partial<TournamentFacts>): TournamentFacts {
  return {
    slug: "s1",
    name: "Season 1",
    leagueId: "l1",
    createdAt: recent(),
    phase: "signups",
    completed: false,
    visibility: "public",
    advertised: false,
    format: "Singles",
    ruleset: "Gen9",
    maxTeams: 16,
    teams: 4,
    droppedTeams: 0,
    applications: 4,
    pendingApplications: 0,
    oldestPendingAt: null,
    lastApplicationAt: recent(),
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

describe("AdminLeagueService", () => {
  let repository: jest.Mocked<AdminLeagueRepository>;
  let service: AdminLeagueService;

  beforeEach(() => {
    repository = {
      leagueFacts: jest
        .fn()
        .mockResolvedValue([
          league({}),
          league({ id: "l2", slug: "johto", name: "Johto", owner: "gone" }),
        ]),
      tournamentFacts: jest
        .fn()
        .mockResolvedValue([
          tournament({}),
          tournament({ slug: "s2", visibility: "private" }),
          tournament({ slug: "orphan", leagueId: "deleted" }),
        ]),
      dailyCounts: jest.fn().mockResolvedValue({
        leagues: [{ date: recent(), count: 2 }],
        tournaments: [],
        signUps: [],
        picks: [],
        matches: [],
      }),
      countCoaches: jest.fn().mockResolvedValue(9),
    } as unknown as jest.Mocked<AdminLeagueRepository>;
    const users = {
      displayNamesFor: jest.fn().mockResolvedValue(
        new Map([
          ["owner", "Red"],
          ["gone", "Deleted User"],
        ]),
      ),
      profileIdsFor: jest
        .fn()
        .mockResolvedValue(new Map([["owner", "profile-1"]])),
    } as unknown as UserService;
    service = new AdminLeagueService(repository, users);
  });

  it("names the owner without sending the account id", async () => {
    const overview = await service.overview("admin");

    expect(overview.tournaments[0].league.owner).toEqual({
      name: "Red",
      profileId: "profile-1",
    });
    expect(JSON.stringify(overview)).not.toContain('"owner":"owner"');
    expect(overview.emptyLeagues).toMatchObject([
      { slug: "johto", owner: { name: "Deleted User", profileId: null } },
    ]);
  });

  it("links only what the viewer can open, and drops orphans", async () => {
    const asAdmin = await service.overview("admin");
    const asOwner = await service.overview("owner");

    expect(asAdmin.tournaments.map((row) => [row.slug, row.viewable])).toEqual([
      ["s1", true],
      ["s2", false],
    ]);
    expect(asOwner.tournaments.map((row) => row.viewable)).toEqual([true, true]);
  });

  it("reads the database once for the page and its charts", async () => {
    const overview = await service.overview("admin");
    const series = await service.timeSeries("week");

    expect(overview.summary.activeCoaches).toBe(9);
    expect(overview.period.leagues).toEqual({ current: 2, previous: 0 });
    expect(series).toMatchObject({ bucket: "week", matches: [] });
    expect(repository.tournamentFacts).toHaveBeenCalledTimes(1);
    expect(repository.dailyCounts).toHaveBeenCalledTimes(1);
  });
});
