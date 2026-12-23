import { ArchiveRepository } from "@modules/archive/archive.repository";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueService } from "@modules/league/league.service";
import { MySeasonsService } from "@modules/league/my-seasons.service";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PowerRankingRepository } from "@modules/power-ranking/power-ranking.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { ExternalTournamentRepository } from "@modules/tournament/sub-modules/external-tournament/external-tournament.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Types } from "mongoose";
import { LeaguesHomeService } from "./leagues-home.service";

const STAGE = new Types.ObjectId();
const TEAM = new Types.ObjectId().toString();
const RIVAL = new Types.ObjectId().toString();

function tournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    name: "Season 4",
    slug: "s4",
    leagueName: "PDBL",
    leagueSlug: "pdbl",
    logo: "league.png",
    format: { name: "Singles" },
    ruleset: { name: "Gen9 NatDex" },
    tierListId: "tl1",
    completedAt: null,
    seasonStart: new Date(Date.now() - 86400000),
    seasonEnd: null,
    draftStart: null,
    signUpDeadline: null,
    signUpAccess: "closed",
    matchSettings: { coachReporting: true },
    tradeSettings: { teams: true, freeAgents: true, approvedBy: "organizers" },
    stages: [{ _id: STAGE }],
    rounds: [],
    trades: [],
    publicSignUpsOpen: () => false,
    ...overrides,
  };
}

function season(overrides: Record<string, unknown> = {}) {
  return {
    phase: "season",
    tournamentId: "t1",
    teamId: TEAM,
    teamName: "The Team",
    teamSlug: "the-team",
    logo: "logo.png",
    leagueName: "PDBL",
    leagueSlug: "pdbl",
    tournamentName: "Season 4",
    tournamentSlug: "s4",
    poolSlug: "pool-a",
    format: "Singles",
    ruleset: "Gen9 NatDex",
    draft: [{ id: "pikachu", name: "Pikachu" }],
    score: { wins: 3, draws: 0, losses: 1, diff: 5 },
    form: ["win", "loss"],
    standing: { rank: 2, of: 12 },
    next: null,
    awaiting: [],
    toApprove: [],
    draftState: null,
    ...overrides,
  };
}

function external(overrides: Record<string, unknown> = {}) {
  return {
    slug: "ext-1",
    teamName: "Away Team",
    leagueName: "Off-Site League",
    format: { name: "VGC" },
    ruleset: { name: "Paldea Dex" },
    team: [],
    unresolvedTeam: [],
    getScore: () => ({ wins: 0, losses: 0, diff: "+0" }),
    getForm: () => [],
    getNextMatch: () => null,
    ...overrides,
  };
}

describe("LeaguesHomeService.getLeaguesHome", () => {
  let seasons: { hosted: jest.Mock };
  let hostedRepo: { findByStaff: jest.Mock; findManyByIds: jest.Mock };
  let leagueService: { getMemberDirectory: jest.Mock };
  let externalRepo: { findByOwner: jest.Mock; countCompletedByOwner: jest.Mock };
  let archiveRepo: { countByOwner: jest.Mock };
  let draftRepo: { findAllByTournaments: jest.Mock };
  let teamRepo: { countUnassignedByTournaments: jest.Mock; findManyByIds: jest.Mock };
  let matchupRepo: {
    progressByStages: jest.Mock;
    findHeldReportsByStages: jest.Mock;
  };
  let applicationRepo: { countByTournaments: jest.Mock };
  let preseason: { cutoff: jest.Mock; field: jest.Mock };
  let rankingRepo: { findBallot: jest.Mock };
  let service: LeaguesHomeService;

  beforeEach(() => {
    seasons = {
      hosted: jest
        .fn()
        .mockResolvedValue({ tournaments: [], organizing: [], completedCount: 0 }),
    };
    hostedRepo = {
      findByStaff: jest.fn().mockResolvedValue([]),
      findManyByIds: jest.fn().mockResolvedValue([]),
    };
    leagueService = {
      getMemberDirectory: jest.fn().mockResolvedValue([]),
    };
    externalRepo = {
      findByOwner: jest.fn().mockResolvedValue([]),
      countCompletedByOwner: jest.fn().mockResolvedValue(0),
    };
    archiveRepo = { countByOwner: jest.fn().mockResolvedValue(0) };
    draftRepo = {
      findAllByTournaments: jest.fn().mockResolvedValue([
        { tournamentId: "t1", status: "COMPLETED", draftStart: new Date() },
      ]),
    };
    teamRepo = {
      countUnassignedByTournaments: jest.fn().mockResolvedValue(new Map()),
      findManyByIds: jest
        .fn()
        .mockResolvedValue([{ _id: RIVAL, teamName: "Rivals" }]),
    };
    matchupRepo = {
      findHeldReportsByStages: jest.fn().mockResolvedValue([]),
      progressByStages: jest.fn().mockResolvedValue([
        { stageId: STAGE.toString(), total: 4, played: 1, held: 0 },
      ]),
    };
    applicationRepo = { countByTournaments: jest.fn().mockResolvedValue(new Map()) };
    preseason = {
      cutoff: jest.fn().mockResolvedValue(new Date()),
      field: jest.fn(),
    };
    rankingRepo = { findBallot: jest.fn().mockResolvedValue(null) };
    service = new LeaguesHomeService(
      seasons as unknown as MySeasonsService,
      hostedRepo as unknown as HostedTournamentRepository,
      externalRepo as unknown as ExternalTournamentRepository,
      archiveRepo as unknown as ArchiveRepository,
      draftRepo as unknown as DraftRepository,
      teamRepo as unknown as TeamRepository,
      matchupRepo as unknown as LeagueMatchupRepository,
      applicationRepo as unknown as TournamentApplicationRepository,
      preseason as unknown as PreseasonService,
      rankingRepo as unknown as PowerRankingRepository,
      leagueService as unknown as LeagueService,
    );
  });

  it("lists your other leagues, leaving out the ones that have a row", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [season()],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([tournament()]);
    const other = { name: "Alpha", leagueSlug: "alpha", tournaments: [] };
    leagueService.getMemberDirectory.mockResolvedValue([other]);

    const { leagues } = await service.getLeaguesHome("auth0|coach");

    expect(leagueService.getMemberDirectory).toHaveBeenCalledWith(
      "auth0|coach",
      new Set(["pdbl"]),
    );
    expect(leagues).toEqual([other]);
  });

  it("asks for hosted seasons without the completed ones", async () => {
    await service.getLeaguesHome("auth0|coach");
    expect(seasons.hosted).toHaveBeenCalledWith("auth0|coach", {
      includeCompleted: false,
    });
  });

  it("gives a coach row its team and always at least one item", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [season()],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([tournament()]);

    const { rows } = await service.getLeaguesHome("auth0|coach");

    expect(rows).toEqual([
      expect.objectContaining({
        id: "hosted:t1",
        roles: { coach: true, organizer: false },
        logo: "league.png",
        teams: [
          expect.objectContaining({
            slug: "the-team",
            poolSlug: "pool-a",
            name: "The Team",
            logo: "logo.png",
            record: { wins: 3, draws: 0, losses: 1 },
          }),
        ],
        items: [{ kind: "noMatch", tier: "waiting", when: null }],
      }),
    ]);
  });

  it("falls back to the league logo when the tournament has none", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [season()],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([
      tournament({ logo: undefined, leagueLogo: "crest.png" }),
    ]);

    const { rows } = await service.getLeaguesHome("auth0|coach");

    expect(rows[0].logo).toBe("crest.png");
  });

  it("puts two of your teams in one tournament on one card", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [
        season(),
        season({
          teamId: "second",
          teamSlug: "second-team",
          teamName: "Second Team",
          poolSlug: "pool-b",
          next: {
            matchupSlug: "m1",
            round: "Week 2",
            opponent: { name: "Rivals", coach: null, logo: null, teamSlug: null },
            when: null,
            exactTime: false,
          },
        }),
      ],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([tournament()]);

    const { rows } = await service.getLeaguesHome("auth0|coach");

    expect(rows).toHaveLength(1);
    expect(rows[0].teams.map((team) => team.slug)).toEqual([
      "the-team",
      "second-team",
    ]);
    expect(rows[0].items).toEqual([
      expect.objectContaining({ kind: "match", team: "second-team" }),
    ]);
  });

  it("merges organizer items into the row of a tournament you also coach", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [season()],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findByStaff.mockResolvedValue([tournament()]);
    matchupRepo.progressByStages.mockResolvedValue([
      { stageId: STAGE.toString(), total: 4, played: 1, held: 2 },
    ]);

    const { rows } = await service.getLeaguesHome("auth0|both");

    expect(rows).toHaveLength(1);
    expect(rows[0].roles).toEqual({ coach: true, organizer: true });
    expect(rows[0].items[0]).toMatchObject({ kind: "reviewScores", count: 2 });
    expect(hostedRepo.findManyByIds).toHaveBeenCalledWith([]);
  });

  it("gives an organizer-only row for a running tournament you staff", async () => {
    hostedRepo.findByStaff.mockResolvedValue([
      tournament({ seasonStart: null, signUpAccess: "open", phase: "signups" }),
      tournament({ id: "done", completedAt: new Date(), phase: "completed" }),
    ]);
    draftRepo.findAllByTournaments.mockResolvedValue([]);
    applicationRepo.countByTournaments.mockResolvedValue(
      new Map([["t1", { total: 3, pending: 3 }]]),
    );

    const { rows } = await service.getLeaguesHome("auth0|organizer");

    expect(rows.map((row) => row.id)).toEqual(["organizer:t1"]);
    expect(rows[0].teams).toEqual([]);
    expect(rows[0].items.map((item) => item.kind)).toEqual([
      "approveSignUps",
      "setup",
    ]);
  });

  it("asks you to grade until every team has a grade, and skips a pending trade", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [season()],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([
      tournament({
        trades: [
          {
            status: "PENDING",
            submittedBy: "auth0|coach",
            agreedAt: new Date(),
            side1: { team: TEAM },
            side2: { team: RIVAL },
          },
        ],
      }),
    ]);
    preseason.cutoff.mockResolvedValue(null);
    preseason.field.mockResolvedValue({
      teams: new Map([
        [TEAM, {}],
        [RIVAL, {}],
      ]),
    });
    rankingRepo.findBallot.mockResolvedValue({
      grades: [{ team: RIVAL, grade: 3 }],
    });

    const { rows } = await service.getLeaguesHome("auth0|coach");

    expect(rows[0].items).toEqual([
      { kind: "grade", tier: "soon", when: null, count: 1, total: 2 },
    ]);
  });

  it("orders rows by their most urgent item", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [
        season(),
        season({
          teamId: "drafting",
          tournamentId: "t2",
          phase: "drafting",
          draftState: {
            status: "IN_PROGRESS",
            picksMade: 1,
            rosterSize: 10,
            onClock: true,
            picksUntil: 0,
            round: 2,
            pick: 3,
            deadline: null,
          },
        }),
      ],
      organizing: [],
      completedCount: 0,
    });
    hostedRepo.findManyByIds.mockResolvedValue([
      tournament(),
      tournament({ id: "t2" }),
    ]);
    externalRepo.findByOwner.mockResolvedValue([external()]);

    const { rows } = await service.getLeaguesHome("auth0|coach");

    expect(rows.map((row) => row.id)).toEqual([
      "hosted:t2",
      "hosted:t1",
      "external:ext-1",
    ]);
  });

  it("adds up completed seasons from every source", async () => {
    seasons.hosted.mockResolvedValue({
      tournaments: [],
      organizing: [],
      completedCount: 2,
    });
    externalRepo.countCompletedByOwner.mockResolvedValue(3);
    archiveRepo.countByOwner.mockResolvedValue(4);

    const { completedCount } = await service.getLeaguesHome("auth0|coach");

    expect(completedCount).toBe(9);
  });
});
