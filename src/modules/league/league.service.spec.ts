import { CoachRepository } from "@modules/coach/coach.repository";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { HostingAccessService } from "@modules/tournament/sub-modules/hosted-tournament/hosting-access.service";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { UploadsService } from "@modules/upload/upload.service";
import { Types } from "mongoose";
import { LeagueRepository } from "./league.repository";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { TournamentDeletionService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-deletion.service";
import { LeagueService } from "./league.service";
import { MySeasonsService } from "./my-seasons.service";
import { SeasonRanksService } from "./season-ranks.service";

function buildService(deps: {
  leagueRepo: LeagueRepository;
  hostedTournamentRepo?: HostedTournamentRepository;
  tierListRepo?: TierListRepository;
  coachRepo?: CoachRepository;
  teamRepo?: TeamRepository;
  draftRepo?: DraftRepository;
  matchupRepo?: LeagueMatchupRepository;
  hosting?: HostingAccessService;
  uploads?: UploadsService;
  applicationRepo?: TournamentApplicationRepository;
  memberOf?: string[];
}) {
  const hostedTournamentRepo =
    deps.hostedTournamentRepo ?? ({} as HostedTournamentRepository);
  const draftRepo = deps.draftRepo ?? ({} as DraftRepository);
  const matchupRepo = deps.matchupRepo ?? ({} as LeagueMatchupRepository);
  return new LeagueService(
    deps.leagueRepo,
    hostedTournamentRepo,
    deps.hosting ?? hostingMock(),
    deps.uploads ?? ({} as UploadsService),
    new MySeasonsService(
      hostedTournamentRepo,
      deps.tierListRepo ?? ({} as TierListRepository),
      deps.coachRepo ?? ({} as CoachRepository),
      deps.teamRepo ?? ({} as TeamRepository),
      draftRepo,
      matchupRepo,
      new SeasonRanksService(matchupRepo, draftRepo),
    ),
    draftRepo,
    deps.coachRepo ??
      ({
        findRunningByAuth0Id: jest.fn().mockResolvedValue([]),
      } as unknown as CoachRepository),
    deps.teamRepo ??
      ({
        findManyByIds: jest.fn().mockResolvedValue([]),
        countApprovedByTournaments: jest.fn().mockResolvedValue(new Map()),
      } as unknown as TeamRepository),
    deps.applicationRepo ??
      ({
        findAllByApplicant: jest.fn().mockResolvedValue([]),
      } as unknown as TournamentApplicationRepository),
    {
      leagueDeletion: jest
        .fn()
        .mockResolvedValue({ allowed: false, reason: null }),
    } as unknown as TournamentDeletionService,
    new TournamentAudienceService(
      {
        findByAuth0Id: jest
          .fn()
          .mockResolvedValue(deps.memberOf?.length ? [{ teamId: "team" }] : []),
      } as unknown as CoachRepository,
      {
        findManyByIds: jest.fn().mockResolvedValue(
          (deps.memberOf ?? []).map((tournamentId) => ({ tournamentId })),
        ),
      } as unknown as TeamRepository,
      {
        findAllByApplicant: jest.fn().mockResolvedValue([]),
      } as unknown as TournamentApplicationRepository,
    ),
  );
}

describe("LeagueService.getDirectory", () => {
  it("lists each league with an advertised live tournament, open sign-ups first", async () => {
    const quiet = buildLeague({ name: "Aardvark League", slug: "aardvark" });
    const recruiting = buildLeague({ name: "Zebra League", slug: "zebra" });
    const open = buildTournament({
      id: "t-open",
      leagueId: recruiting._id.toString(),
      leagueSlug: "zebra",
      slug: "s2",
      name: "Season 2",
      signUpDeadline: new Date(Date.now() + 86_400_000),
      phase: "signups",
    });
    const running = buildTournament({
      id: "t-running",
      leagueId: recruiting._id.toString(),
      leagueSlug: "zebra",
      slug: "s1",
      name: "Season 1",
      signUpAccess: "closed",
      phase: "matches",
    });
    const unopened = buildTournament({
      id: "t-unopened",
      leagueId: quiet._id.toString(),
      leagueSlug: "aardvark",
      slug: "s3",
      name: "Season 3",
      signUpAccess: "closed",
    });
    const leagueRepo = {
      findManyByIds: jest.fn().mockResolvedValue([recruiting]),
    } as unknown as LeagueRepository;
    const hostedTournamentRepo = {
      findAdvertisedActive: jest
        .fn()
        .mockResolvedValue([open, running, unopened]),
    } as unknown as HostedTournamentRepository;
    const teamRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
      countApprovedByTournaments: jest
        .fn()
        .mockResolvedValue(new Map([["t-running", 8]])),
    } as unknown as TeamRepository;
    const draftRepo = {
      findAllByTournaments: jest
        .fn()
        .mockResolvedValue([{ tournamentId: "t-running", status: "COMPLETED" }]),
    } as unknown as DraftRepository;

    const result = await buildService({
      leagueRepo,
      hostedTournamentRepo,
      teamRepo,
      draftRepo,
    }).getDirectory();

    expect(leagueRepo.findManyByIds).toHaveBeenCalledWith([
      recruiting._id.toString(),
    ]);
    expect(result.leagues).toEqual([
      expect.objectContaining({
        leagueSlug: "zebra",
        status: "signups",
        role: null,
        tournaments: [
          expect.objectContaining({
            tournamentSlug: "s2",
            status: "signups",
            teamSlug: null,
            applied: false,
          }),
          expect.objectContaining({ tournamentSlug: "s1", status: "season" }),
        ],
      }),
    ]);
  });

  it("tells a signed-in viewer their role, team and pending sign-ups", async () => {
    const league = buildLeague({ slug: "zebra", owner: "auth0|someone" });
    league.organizers = [{ sub: "auth0|viewer", name: "Viewer" }];
    const coaching = buildTournament({
      id: "t-coach",
      leagueId: league._id.toString(),
      leagueSlug: "zebra",
      slug: "coach",
    });
    const applying = buildTournament({
      id: "t-apply",
      leagueId: league._id.toString(),
      leagueSlug: "zebra",
      slug: "apply",
    });
    const teamId = new Types.ObjectId();
    const coachRepo = {
      findRunningByAuth0Id: jest.fn().mockResolvedValue([{ teamId }]),
    } as unknown as CoachRepository;
    const teamRepo = {
      findManyByIds: jest
        .fn()
        .mockResolvedValue([{ tournamentId: "t-coach", slug: "my-team" }]),
      countApprovedByTournaments: jest.fn().mockResolvedValue(new Map()),
    } as unknown as TeamRepository;
    const applicationRepo = {
      findAllByApplicant: jest.fn().mockResolvedValue([
        { tournamentId: "t-apply", status: "pending" },
        { tournamentId: "t-coach", status: "pending" },
      ]),
    } as unknown as TournamentApplicationRepository;

    const result = await buildService({
      leagueRepo: {
        findManyByIds: jest.fn().mockResolvedValue([league]),
      } as unknown as LeagueRepository,
      hostedTournamentRepo: {
        findAdvertisedActive: jest
          .fn()
          .mockResolvedValue([coaching, applying]),
      } as unknown as HostedTournamentRepository,
      coachRepo,
      teamRepo,
      applicationRepo,
      draftRepo: {
        findAllByTournaments: jest.fn().mockResolvedValue([]),
      } as unknown as DraftRepository,
    }).getDirectory("auth0|viewer");

    expect(teamRepo.findManyByIds).toHaveBeenCalledWith([teamId]);
    expect(result.leagues[0]).toMatchObject({
      role: "organizer",
      tournaments: [
        { tournamentSlug: "coach", teamSlug: "my-team", applied: false },
        { tournamentSlug: "apply", teamSlug: null, applied: true },
      ],
    });
  });
});

describe("LeagueService.getMemberDirectory", () => {
  it("lists leagues you run or coached in, minus the excluded, with their live seasons", async () => {
    const run = buildLeague({ name: "Run League", slug: "run" });
    const busy = buildLeague({ name: "Busy League", slug: "busy" });
    const coached = buildLeague({ name: "Coached League", slug: "coached" });
    const leagueRepo = {
      findManagedBy: jest.fn().mockResolvedValue([run]),
      findManyByIds: jest.fn().mockResolvedValue([busy, coached]),
    } as unknown as LeagueRepository;
    const hostedTournamentRepo = {
      findByParticipant: jest.fn().mockResolvedValue([
        buildTournament({ leagueId: run._id.toString() }),
        buildTournament({ leagueId: busy._id.toString() }),
        buildTournament({ leagueId: coached._id.toString() }),
      ]),
      findActiveInLeagues: jest.fn().mockResolvedValue([
        buildTournament({
          id: "t-next",
          slug: "season-5",
          leagueSlug: "coached",
          phase: "signups",
          signUpDeadline: new Date("2099-01-01"),
        }),
      ]),
    } as unknown as HostedTournamentRepository;

    const result = await buildService({
      leagueRepo,
      hostedTournamentRepo,
    }).getMemberDirectory("auth0|owner", new Set(["busy"]));

    expect(leagueRepo.findManyByIds).toHaveBeenCalledWith([
      busy._id.toString(),
      coached._id.toString(),
    ]);
    expect(result.map((league) => league.leagueSlug)).toEqual([
      "coached",
      "run",
    ]);
    expect(result[0].tournaments).toEqual([
      expect.objectContaining({
        tournamentSlug: "season-5",
        status: "signups",
        teamSlug: null,
        applied: false,
      }),
    ]);
  });

  it("shows a season still in setup only in leagues you run", async () => {
    const run = buildLeague({ name: "Run League", slug: "run", owner: "auth0|me" });
    const coached = buildLeague({ name: "Coached League", slug: "coached" });
    const leagueRepo = {
      findManagedBy: jest.fn().mockResolvedValue([run]),
      findManyByIds: jest.fn().mockResolvedValue([coached]),
    } as unknown as LeagueRepository;
    const hostedTournamentRepo = {
      findByParticipant: jest
        .fn()
        .mockResolvedValue([
          buildTournament({ leagueId: coached._id.toString() }),
        ]),
      findActiveInLeagues: jest.fn().mockResolvedValue([
        buildTournament({
          id: "t-run",
          slug: "run-next",
          leagueId: run._id.toString(),
          leagueSlug: "run",
          phase: "setup",
        }),
        buildTournament({
          id: "t-coached",
          slug: "coached-next",
          leagueId: coached._id.toString(),
          leagueSlug: "coached",
          phase: "setup",
        }),
      ]),
    } as unknown as HostedTournamentRepository;

    const result = await buildService({
      leagueRepo,
      hostedTournamentRepo,
    }).getMemberDirectory("auth0|me", new Set());

    expect(
      result.map((league) => [
        league.leagueSlug,
        league.tournaments.map((t) => t.tournamentSlug),
      ]),
    ).toEqual([
      ["run", ["run-next"]],
      ["coached", []],
    ]);
  });
});

function hostingMock(canHost = true) {
  return {
    canHost: jest.fn().mockResolvedValue(canHost),
    access: jest.fn().mockResolvedValue({
      canHost,
      tournament: canHost
        ? { allowed: true }
        : { allowed: false, reason: "restricted" },
    }),
    assertCanCreateLeague: jest.fn(async () => {
      if (!canHost) throw Object.assign(new Error(), { code: "LR-002" });
    }),
  } as unknown as jest.Mocked<HostingAccessService>;
}

function buildLeague(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    name: "Spring League",
    slug: "springleague",
    description: "A friendly league",
    owner: "auth0|owner",
    logo: "league-logo",
    ...overrides,
  } as any;
}

function buildTournament(overrides: Record<string, unknown> = {}) {
  return {
    name: "Spring Cup",
    slug: "springcup",
    description: "The spring cup",
    tierListId: "tierlist-1",
    hasTierList: true,
    format: { name: "Singles" },
    ruleset: { name: "Gen9 NatDex" },
    signUpDeadline: new Date("2026-01-01"),
    draftStart: new Date("2026-01-15"),
    draftEnd: new Date("2026-01-20"),
    seasonStart: new Date("2026-02-01"),
    seasonEnd: new Date("2026-04-01"),
    logo: "tournament-logo",
    discord: "discord-invite",
    signUpAccess: "open",
    phase: "signups",
    visibility: "public",
    viewers: [],
    owner: "auth0|tournament-owner",
    staff: [],
    publicSignUpsOpen(now?: number) {
      return HostedTournament.prototype.publicSignUpsOpen.call(this, now);
    },
    signUpMode(now?: number, invited?: boolean) {
      return HostedTournament.prototype.signUpMode.call(this, now, invited);
    },
    ...overrides,
  } as any;
}

function buildTierList(
  overrides: { format?: string; ruleset?: string } & Record<string, unknown> = {},
) {
  const { format = "Singles", ruleset = "Gen9 NatDex", ...rest } = overrides;
  return {
    format: { name: format },
    ruleset: { name: ruleset },
    ...rest,
  } as any;
}

describe("LeagueService.getLeagueSummary", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let hostedTournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let service: LeagueService;

  beforeEach(() => {
    leagueRepo = { findBySlug: jest.fn() } as unknown as jest.Mocked<LeagueRepository>;
    hostedTournamentRepo = {
      findAllByLeague: jest.fn(),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    tierListRepo = { findById: jest.fn() } as unknown as jest.Mocked<TierListRepository>;
    coachRepo = {
      findByAuth0Id: jest.fn(),
      findRunningByAuth0Id: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<CoachRepository>;
    teamRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
      findChampionsByTournaments: jest.fn().mockResolvedValue(new Map()),
    } as unknown as jest.Mocked<TeamRepository>;
    draftRepo = {
      findManyByIds: jest.fn(),
      findAllByTournaments: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;
    matchupRepo = {
      findScoringByStages: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;
    service = buildService({
      leagueRepo,
      hostedTournamentRepo,
      tierListRepo,
      coachRepo,
      teamRepo,
      draftRepo,
      matchupRepo,
    });
  });

  it("looks up tournaments using the resolved league", async () => {
    const league = buildLeague();
    leagueRepo.findBySlug.mockResolvedValue(league);
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([]);

    await service.getLeagueSummary("springleague");

    expect(leagueRepo.findBySlug).toHaveBeenCalledWith("springleague");
    expect(hostedTournamentRepo.findAllByLeague).toHaveBeenCalledWith(league);
  });

  it("returns the league's own identity fields alongside an empty tournaments list", async () => {
    const league = buildLeague();
    leagueRepo.findBySlug.mockResolvedValue(league);
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([]);

    const result = await service.getLeagueSummary("springleague");

    expect(result).toEqual({
      name: "Spring League",
      leagueSlug: "springleague",
      description: "A friendly league",
      logo: "league-logo",
      tournaments: [],
      isOwner: false,
      deletion: null,
      role: null,
      newTournamentDefaults: null,
      hosting: null,
    });
  });

  it("keeps a tournament that has no tier list yet", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({ format: undefined, ruleset: undefined }),
    ]);

    const result = await service.getLeagueSummary("springleague");

    expect(result.tournaments).toHaveLength(1);
    expect(result.tournaments[0].format).toBeNull();
    expect(result.tournaments[0].ruleset).toBeNull();
  });

  it("reports each tournament's stored phase, not one read from its dates", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({
        id: "t-late",
        slug: "late",
        seasonEnd: new Date("2020-01-01"),
        phase: "matches",
      }),
      buildTournament({
        id: "t-open",
        slug: "open",
        signUpDeadline: new Date(Date.now() + 86_400_000),
        phase: "signups",
      }),
      buildTournament({
        id: "t-unopened",
        slug: "unopened",
        signUpDeadline: new Date(Date.now() + 86_400_000),
        signUpAccess: "closed",
      }),
      buildTournament({
        id: "t-done",
        slug: "done",
        completedAt: new Date(),
        phase: "completed",
      }),
    ]);

    const result = await service.getLeagueSummary("springleague");

    expect(
      result.tournaments.map((tournament) => [
        tournament.tournamentSlug,
        tournament.phase,
        tournament.status,
      ]),
    ).toEqual([
      ["late", "season", "season"],
      ["open", "upcoming", "signups"],
      ["unopened", "upcoming", "upcoming"],
      ["done", "completed", "between"],
    ]);
  });

  it("hides a tournament still in setup from everyone but organizers", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({ id: "t-live", slug: "live" }),
      buildTournament({
        id: "t-setup",
        slug: "setup",
        phase: "setup",
        signUpDeadline: new Date(Date.now() + 86_400_000),
      }),
    ]);

    const visitor = await service.getLeagueSummary("springleague");
    const coach = await service.getLeagueSummary("springleague", "auth0|coach");
    const owner = await service.getLeagueSummary("springleague", "auth0|owner");

    expect(visitor.tournaments.map((t) => t.tournamentSlug)).toEqual(["live"]);
    expect(coach.tournaments.map((t) => t.tournamentSlug)).toEqual(["live"]);
    expect(
      owner.tournaments.map((t) => [t.tournamentSlug, t.announced, t.status]),
    ).toEqual([
      ["live", true, "upcoming"],
      ["setup", false, "upcoming"],
    ]);
  });

  it("names each completed season's champion", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({ id: "t-done", slug: "done", phase: "completed" }),
      buildTournament({ id: "t-live", slug: "live" }),
    ]);
    teamRepo.findChampionsByTournaments.mockResolvedValue(
      new Map([
        [
          "t-done",
          {
            slug: "gyms",
            teamName: "Gym Leaders",
            logo: "gym-logo",
            primaryCoach: { name: "Brock" },
          } as any,
        ],
      ]),
    );

    const result = await service.getLeagueSummary("springleague");

    expect(teamRepo.findChampionsByTournaments).toHaveBeenCalledWith(["t-done"]);
    expect(result.tournaments.map((t) => t.champion)).toEqual([
      { teamSlug: "gyms", name: "Gym Leaders", logo: "gym-logo", coach: "Brock" },
      null,
    ]);
  });

  it("gives the owner defaults from the latest tournament", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({ slug: "old", name: "Old Cup" }),
      buildTournament({
        slug: "new",
        name: "New Cup",
      }),
    ]);

    const result = await service.getLeagueSummary(
      "springleague",
      "auth0|owner",
    );

    expect(result.isOwner).toBe(true);
    expect(result.newTournamentDefaults).toEqual({
      copyFrom: { tournamentSlug: "new", name: "New Cup" },
      tierLists: [
        {
          tournamentSlug: "new",
          name: "New Cup",
          format: "Singles",
          ruleset: "Gen9 NatDex",
        },
        {
          tournamentSlug: "old",
          name: "Old Cup",
          format: "Singles",
          ruleset: "Gen9 NatDex",
        },
      ],
    });
  });

  it("offers only tournaments with a tier list to branch from", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([
      buildTournament({ slug: "old", name: "Old Cup" }),
      buildTournament({ slug: "new", name: "New Cup", hasTierList: false }),
    ]);

    const result = await service.getLeagueSummary(
      "springleague",
      "auth0|owner",
    );

    expect(
      result.newTournamentDefaults?.tierLists.map((t) => t.tournamentSlug),
    ).toEqual(["old"]);
  });

  it("lets a league organizer create tournaments without the hosting role", async () => {
    leagueRepo.findBySlug.mockResolvedValue(
      buildLeague({ organizers: [{ sub: "auth0|organizer", name: "Brock" }] }),
    );
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([buildTournament()]);

    const result = await service.getLeagueSummary(
      "springleague",
      "auth0|organizer",
    );

    expect(result.isOwner).toBe(false);
    expect(result.role).toBe("organizer");
    expect(result.hosting).toEqual({
      canHost: true,
      canCreateTournament: true,
      reason: null,
    });
  });

  it("gives other viewers no creation defaults", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([buildTournament()]);

    const result = await service.getLeagueSummary(
      "springleague",
      "auth0|someone",
    );

    expect(result.isOwner).toBe(false);
    expect(result.newTournamentDefaults).toBeNull();
    expect(result.hosting).toBeNull();
  });

  it("tells the owner whether they can add a tournament", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague());
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([]);

    const result = await service.getLeagueSummary(
      "springleague",
      "auth0|owner",
    );

    expect(result.hosting).toEqual({
      canHost: true,
      canCreateTournament: true,
      reason: null,
    });
  });

  it("reads format/ruleset off the tournament without fetching its tier list", async () => {
    const league = buildLeague();
    const tournament = buildTournament({
      format: { name: "VGC" },
      ruleset: { name: "Paldea Dex" },
    });
    leagueRepo.findBySlug.mockResolvedValue(league);
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([tournament]);

    const result = await service.getLeagueSummary("springleague");

    expect(tierListRepo.findById).not.toHaveBeenCalled();
    expect(result.tournaments).toEqual([
      {
        phase: "upcoming",
        status: "upcoming",
        announced: true,
        teamSlug: null,
        applied: false,
        champion: null,
        name: "Spring Cup",
        tournamentSlug: "springcup",
        description: "The spring cup",
        format: "VGC",
        ruleset: "Paldea Dex",
        signUpDeadline: tournament.signUpDeadline,
        draftStart: tournament.draftStart,
        draftEnd: tournament.draftEnd,
        seasonStart: tournament.seasonStart,
        seasonEnd: tournament.seasonEnd,
        logo: "tournament-logo",
        discord: "discord-invite",
        completedAt: null,
      },
    ]);
  });

  it("processes multiple tournaments and preserves their order", async () => {
    const league = buildLeague();
    const tournamentA = buildTournament({
      slug: "a",
      format: { name: "format-a" },
    });
    const tournamentB = buildTournament({
      slug: "b",
      format: { name: "format-b" },
    });
    leagueRepo.findBySlug.mockResolvedValue(league);
    hostedTournamentRepo.findAllByLeague.mockResolvedValue([tournamentA, tournamentB]);

    const result = await service.getLeagueSummary("springleague");

    expect(result.tournaments.map((t) => t.tournamentSlug)).toEqual(["a", "b"]);
    expect(result.tournaments[0].format).toBe("format-a");
    expect(result.tournaments[1].format).toBe("format-b");
  });
});

function buildSideResult(left: number) {
  return { score: left, pokemon: new Map() };
}

function buildScoringMatchup(options: {
  round: Types.ObjectId;
  side1Team: Types.ObjectId;
  side2Team: Types.ObjectId;
  side1Score: number;
  side2Score: number;
  side1Left: number;
  side2Left: number;
  winner: "side1" | "side2" | "draw";
}) {
  return {
    round: options.round,
    winner: options.winner,
    forfeit: false,
    side1: { team: options.side1Team, score: options.side1Score },
    side2: { team: options.side2Team, score: options.side2Score },
    results: [
      {
        winner: options.winner,
        side1: buildSideResult(options.side1Left),
        side2: buildSideResult(options.side2Left),
      },
    ],
  } as any;
}

function buildParticipantTournament(
  overrides: Record<string, unknown> = {},
): any {
  const tournamentId = new Types.ObjectId();
  return {
    id: tournamentId.toString(),
    name: "Spring Cup",
    slug: "springcup",
    leagueId: "league-1",
    tierListId: "tierlist-1",
    stages: [{ _id: new Types.ObjectId() }],
    rounds: [{ _id: new Types.ObjectId(), name: "Round 1" }],
    currentRoundIndex: 0,
    trades: [],
    forfeit: { gameDiff: 3, pokemonDiff: 6 },
    diffMode: "pokemon",
    format: { name: "Singles" },
    ruleset: { name: "Gen9 NatDex" },
    logo: undefined,
    discord: undefined,
    ...overrides,
  };
}

function buildParticipantTeam(
  tournamentId: string,
  overrides: Record<string, unknown> = {},
): any {
  return {
    _id: new Types.ObjectId(),
    tournamentId: new Types.ObjectId(tournamentId),
    teamName: "The Team",
    coach: { name: "Coach" },
    primaryCoach: { name: "Coach" },
    pickLog: [],
    draftId: undefined,
    ...overrides,
  };
}

describe("LeagueService.getLeagues", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let hostedTournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let service: LeagueService;

  beforeEach(() => {
    leagueRepo = {
      findById: jest.fn().mockResolvedValue(buildLeague()),
      findManagedBy: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueRepository>;
    hostedTournamentRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
      findByStaff: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    tierListRepo = {
      findRosterFormes: jest.fn().mockResolvedValue(new Map()),
    } as unknown as jest.Mocked<TierListRepository>;
    coachRepo = {
      findByAuth0Id: jest
        .fn()
        .mockResolvedValue([{ teamId: new Types.ObjectId() }]),
    } as unknown as jest.Mocked<CoachRepository>;
    teamRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<TeamRepository>;
    draftRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
      findAllByTournaments: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;
    matchupRepo = {
      findScoringByStages: jest.fn().mockResolvedValue([]),
      findSeasonByStages: jest.fn().mockResolvedValue([]),
      fingerprintsByStages: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;
    service = buildService({
      leagueRepo,
      hostedTournamentRepo,
      tierListRepo,
      coachRepo,
      teamRepo,
      draftRepo,
      matchupRepo,
    });
  });

  it("files an organizer-completed tournament under completed with its stored outcome", async () => {
    const completedAt = new Date("2026-09-30T00:00:00Z");
    const tournament = buildParticipantTournament({ completedAt });
    const team = buildParticipantTeam(tournament.id, {
      outcome: { placement: 1, of: 8, label: "Champion", champion: true },
    });
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);

    const { tournaments } = await service.getLeagues("user-1");

    expect(tournaments[0]).toMatchObject({
      phase: "completed",
      completedAt,
      completedByOrganizer: true,
      next: null,
      outcome: { placement: 1, of: 8, label: "Champion", champion: true },
    });
  });

  it("files a tournament under completed when only the coach marked it", async () => {
    const tournament = buildParticipantTournament();
    const team = buildParticipantTeam(tournament.id);
    const completedAt = new Date("2026-10-01T00:00:00Z");
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);
    coachRepo.findByAuth0Id.mockResolvedValue([
      { teamId: team._id, completedAt },
    ] as never);

    const { tournaments } = await service.getLeagues("user-1");

    expect(tournaments[0]).toMatchObject({
      phase: "completed",
      completedAt,
      completedByOrganizer: false,
      outcome: null,
    });
  });

  it("scores a team from the matchups it appears in", async () => {
    const tournament = buildParticipantTournament();
    const team = buildParticipantTeam(tournament.id);
    const opponent = new Types.ObjectId();
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);
    matchupRepo.findScoringByStages.mockResolvedValue([
      buildScoringMatchup({
        round: tournament.rounds[0]._id,
        side1Team: team._id,
        side2Team: opponent,
        side1Score: 2,
        side2Score: 0,
        side1Left: 4,
        side2Left: 0,
        winner: "side1",
      }),
      buildScoringMatchup({
        round: tournament.rounds[0]._id,
        side1Team: opponent,
        side2Team: team._id,
        side1Score: 3,
        side2Score: 1,
        side1Left: 2,
        side2Left: 0,
        winner: "side1",
      }),
    ] as any);

    const result = await service.getLeagues("auth0|coach");

    expect(result.tournaments[0].score).toEqual({
      wins: 1,
      draws: 0,
      losses: 1,
      diff: 2,
    });
  });

  it("reports the game diff instead when the tournament scores by game", async () => {
    const tournament = buildParticipantTournament({ diffMode: "game" });
    const team = buildParticipantTeam(tournament.id);
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);
    matchupRepo.findScoringByStages.mockResolvedValue([
      buildScoringMatchup({
        round: tournament.rounds[0]._id,
        side1Team: team._id,
        side2Team: new Types.ObjectId(),
        side1Score: 2,
        side2Score: 0,
        side1Left: 4,
        side2Left: 0,
        winner: "side1",
      }),
    ] as any);

    const result = await service.getLeagues("auth0|coach");

    expect(result.tournaments[0].score).toEqual({
      wins: 1,
      draws: 0,
      losses: 0,
      diff: 2,
    });
  });

  it("leaves the score off a tournament whose schedule does not exist yet", async () => {
    const tournament = buildParticipantTournament();
    const team = buildParticipantTeam(tournament.id);
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);
    matchupRepo.findScoringByStages.mockResolvedValue([]);

    const result = await service.getLeagues("auth0|coach");

    expect(result.tournaments[0].score).toBeUndefined();
  });

  it("keeps each team's record to its own tournament", async () => {
    const tournamentA = buildParticipantTournament({ slug: "a" });
    const tournamentB = buildParticipantTournament({ slug: "b" });
    const teamA = buildParticipantTeam(tournamentA.id);
    const teamB = buildParticipantTeam(tournamentB.id);
    hostedTournamentRepo.findManyByIds.mockResolvedValue([
      tournamentA,
      tournamentB,
    ]);
    teamRepo.findManyByIds.mockResolvedValue([teamA, teamB]);
    matchupRepo.findScoringByStages.mockResolvedValue([
      buildScoringMatchup({
        round: tournamentA.rounds[0]._id,
        side1Team: teamA._id,
        side2Team: new Types.ObjectId(),
        side1Score: 2,
        side2Score: 0,
        side1Left: 2,
        side2Left: 0,
        winner: "side1",
      }),
      buildScoringMatchup({
        round: tournamentB.rounds[0]._id,
        side1Team: teamB._id,
        side2Team: new Types.ObjectId(),
        side1Score: 0,
        side2Score: 2,
        side1Left: 0,
        side2Left: 3,
        winner: "side2",
      }),
    ] as any);

    const result = await service.getLeagues("auth0|coach");

    const bySlug = new Map(
      result.tournaments.map((t) => [t.tournamentSlug, t.score]),
    );
    expect(bySlug.get("a")).toEqual({ wins: 1, draws: 0, losses: 0, diff: 2 });
    expect(bySlug.get("b")).toEqual({ wins: 0, draws: 0, losses: 1, diff: -3 });
  });

  it("lists a tournament the user only organizes under organizing", async () => {
    const tournament = buildParticipantTournament({
      owner: "auth0|owner",
      leagueName: "PDBL",
      leagueSlug: "pdbl",
      phase: "drafting",
    });
    hostedTournamentRepo.findByStaff.mockResolvedValue([tournament]);

    const result = await service.getLeagues("auth0|owner");

    expect(result.tournaments).toEqual([]);
    expect(result.organizing).toEqual([
      expect.objectContaining({
        tournamentSlug: "springcup",
        leagueSlug: "pdbl",
        owner: true,
        phase: "drafting",
      }),
    ]);
  });

  it("lists the leagues the user runs and whether they can start a tournament", async () => {
    leagueRepo.findManagedBy.mockResolvedValue([
      buildLeague(),
      buildLeague({
        slug: "fallcup",
        name: "Fall Cup",
        owner: "auth0|someone",
        organizers: [{ sub: "auth0|owner", name: "Host" }],
      }),
    ]);

    const result = await service.getOwnedLeagues("auth0|owner");

    expect(result.leagues).toEqual([
      {
        leagueSlug: "springleague",
        name: "Spring League",
        logo: "league-logo",
        role: "owner",
        canCreateTournament: true,
      },
      {
        leagueSlug: "fallcup",
        name: "Fall Cup",
        logo: "league-logo",
        role: "organizer",
        canCreateTournament: true,
      },
    ]);
  });

  it("lets an organizer create tournaments even when they can't host their own", async () => {
    service = buildService({ leagueRepo, hosting: hostingMock(false) });
    leagueRepo.findManagedBy.mockResolvedValue([
      buildLeague({ owner: "auth0|someone", organizers: [{ sub: "auth0|me", name: "Me" }] }),
    ]);

    const result = await service.getOwnedLeagues("auth0|me");

    expect(result.leagues[0]).toMatchObject({
      role: "organizer",
      canCreateTournament: true,
    });
  });

  it("returns nothing for someone who runs no leagues", async () => {
    const result = await service.getOwnedLeagues("auth0|coach");

    expect(result).toEqual({ leagues: [] });
  });

  it("leaves a tournament the user coaches in out of organizing", async () => {
    const tournament = buildParticipantTournament({ owner: "auth0|coach" });
    const team = buildParticipantTeam(tournament.id);
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    hostedTournamentRepo.findByStaff.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);

    const result = await service.getLeagues("auth0|coach");

    expect(result.tournaments).toHaveLength(1);
    expect(result.organizing).toEqual([]);
  });

  it("asks for every stage's matchups in one query", async () => {
    const stageA = new Types.ObjectId();
    const stageB = new Types.ObjectId();
    const tournament = buildParticipantTournament({
      stages: [{ _id: stageA }, { _id: stageB }],
    });
    const team = buildParticipantTeam(tournament.id);
    hostedTournamentRepo.findManyByIds.mockResolvedValue([tournament]);
    teamRepo.findManyByIds.mockResolvedValue([team]);

    await service.getLeagues("auth0|coach");

    expect(matchupRepo.findScoringByStages).toHaveBeenCalledTimes(1);
    expect(matchupRepo.findScoringByStages).toHaveBeenCalledWith(
      [stageA, stageB],
      [team._id],
    );
  });
});

describe("LeagueService.createLeague", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;

  function serviceWith(canHost: boolean) {
    return buildService({ leagueRepo, hosting: hostingMock(canHost) });
  }

  beforeEach(() => {
    leagueRepo = {
      create: jest.fn().mockResolvedValue(buildLeague({ slug: "fresh" })),
    } as unknown as jest.Mocked<LeagueRepository>;
  });

  it("refuses users who can't host", async () => {
    await expect(
      serviceWith(false).createLeague("auth0|user", { name: "Spring" }),
    ).rejects.toMatchObject({ code: "LR-002" });
    expect(leagueRepo.create).not.toHaveBeenCalled();
  });

  it("creates the league for a host and returns its slug", async () => {
    const result = await serviceWith(true).createLeague("auth0|user", {
      name: "Spring",
      description: "",
    });

    expect(leagueRepo.create).toHaveBeenCalledWith({
      name: "Spring",
      description: undefined,
      owner: "auth0|user",
    });
    expect(result).toEqual({ leagueSlug: "fresh" });
  });

  it("reports capabilities without creating anything", async () => {
    await expect(
      serviceWith(false).getCapabilities("auth0|user"),
    ).resolves.toEqual({ canCreateLeague: false, reason: "restricted" });
    expect(leagueRepo.create).not.toHaveBeenCalled();
  });
});

describe("LeagueService.updateLeague", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let uploads: jest.Mocked<UploadsService>;
  let service: LeagueService;
  const league = buildLeague({ logo: "league-logos/old.png" });

  beforeEach(() => {
    leagueRepo = {
      findBySlug: jest.fn().mockResolvedValue(league),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<LeagueRepository>;
    uploads = {
      claimUpload: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<UploadsService>;
    service = buildService({ leagueRepo, uploads });
  });

  it("only lets the owner or an organizer edit the league", async () => {
    await expect(
      service.updateLeague("springleague", "auth0|other", { name: "New" }),
    ).rejects.toMatchObject({ code: "LR-005" });
    expect(leagueRepo.update).not.toHaveBeenCalled();

    leagueRepo.findBySlug.mockResolvedValue(
      buildLeague({ organizers: [{ sub: "auth0|organizer", name: "Brock" }] }),
    );
    await service.updateLeague("springleague", "auth0|organizer", { name: "New" });
    expect(leagueRepo.update).toHaveBeenCalled();
  });

  it("claims a new logo as a league logo before saving it", async () => {
    await service.updateLeague("springleague", "auth0|owner", {
      logo: "league-logos/new.png",
    });

    expect(uploads.claimUpload).toHaveBeenCalledWith("league-logos/new.png", {
      uploadedBy: "auth0|owner",
      folder: "league-logos",
      relatedEntityId: league._id.toString(),
    });
    expect(leagueRepo.update).toHaveBeenCalledWith(
      league._id,
      expect.objectContaining({ logo: "league-logos/new.png" }),
    );
  });

  it("doesn't re-claim the logo it already has", async () => {
    await service.updateLeague("springleague", "auth0|owner", {
      logo: "league-logos/old.png",
    });

    expect(uploads.claimUpload).not.toHaveBeenCalled();
  });

  it("clears the logo and an emptied description", async () => {
    await service.updateLeague("springleague", "auth0|owner", {
      logo: null,
      description: "",
    });

    expect(leagueRepo.update).toHaveBeenCalledWith(league._id, {
      name: undefined,
      description: null,
      logo: null,
    });
  });

  it("writes nothing for an empty update", async () => {
    await service.updateLeague("springleague", "auth0|owner", {});

    expect(leagueRepo.update).not.toHaveBeenCalled();
  });
});

describe("private tournaments on league surfaces", () => {
  const league = buildLeague({ slug: "springleague" });
  const publicOne = () =>
    buildTournament({
      id: "t-public",
      slug: "open-cup",
      leagueId: league._id.toString(),
      leagueSlug: "springleague",
      phase: "matches",
    });
  const privateOne = () =>
    buildTournament({
      id: "t-private",
      slug: "secret-cup",
      leagueId: league._id.toString(),
      leagueSlug: "springleague",
      phase: "matches",
      visibility: "private",
      viewers: ["auth0|linked"],
      owner: "auth0|owner",
    });
  const viewers: [string, string | undefined, string[], boolean][] = [
    ["a signed-out visitor", undefined, [], false],
    ["a stranger", "auth0|stranger", [], false],
    ["a member", "auth0|member", ["t-private"], true],
    ["a link viewer", "auth0|linked", [], true],
    ["the league owner", "auth0|owner", [], true],
  ];

  describe.each(viewers)("for %s", (_label, sub, memberOf, sees) => {
    const expected = sees ? ["open-cup", "secret-cup"] : ["open-cup"];

    it("filters the league page", async () => {
      const service = buildService({
        leagueRepo: {
          findBySlug: jest.fn().mockResolvedValue(league),
        } as unknown as LeagueRepository,
        hostedTournamentRepo: {
          findAllByLeague: jest
            .fn()
            .mockResolvedValue([publicOne(), privateOne()]),
        } as unknown as HostedTournamentRepository,
        teamRepo: {
          findManyByIds: jest.fn().mockResolvedValue([]),
          findChampionsByTournaments: jest.fn().mockResolvedValue(new Map()),
        } as unknown as TeamRepository,
        memberOf,
      });

      const result = await service.getLeagueSummary("springleague", sub);

      expect(result.tournaments.map((t) => t.tournamentSlug)).toEqual(expected);
    });

    it("filters the public directory", async () => {
      const service = buildService({
        leagueRepo: {
          findManyByIds: jest.fn().mockResolvedValue([league]),
        } as unknown as LeagueRepository,
        hostedTournamentRepo: {
          findAdvertisedActive: jest
            .fn()
            .mockResolvedValue([publicOne(), privateOne()]),
        } as unknown as HostedTournamentRepository,
        memberOf,
      });

      const result = await service.getDirectory(sub);

      expect(
        result.leagues[0].tournaments.map((t) => t.tournamentSlug),
      ).toEqual(expected);
    });
  });

  it("filters the member directory for a coach but not for the league manager", async () => {
    const managed = buildLeague({ slug: "mine", owner: "auth0|me" });
    const hostedTournamentRepo = {
      findByParticipant: jest.fn().mockResolvedValue([
        buildTournament({ leagueId: league._id.toString() }),
      ]),
      findActiveInLeagues: jest.fn().mockResolvedValue([
        privateOne(),
        buildTournament({
          id: "t-mine",
          slug: "mine-private",
          leagueId: managed._id.toString(),
          leagueSlug: "mine",
          phase: "matches",
          visibility: "private",
        }),
      ]),
    } as unknown as HostedTournamentRepository;
    const leagueRepo = {
      findManagedBy: jest.fn().mockResolvedValue([managed]),
      findManyByIds: jest.fn().mockResolvedValue([league]),
    } as unknown as LeagueRepository;

    const result = await buildService({
      leagueRepo,
      hostedTournamentRepo,
    }).getMemberDirectory("auth0|me", new Set());

    expect(
      result.map((entry) => [
        entry.leagueSlug,
        entry.tournaments.map((t) => t.tournamentSlug),
      ]),
    ).toEqual([
      ["mine", ["mine-private"]],
      ["springleague", []],
    ]);
  });
});
