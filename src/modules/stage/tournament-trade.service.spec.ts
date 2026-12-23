import { EventEmitter2 } from "@nestjs/event-emitter";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { tierId } from "../tier-list/tier-list.test-ids";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { Test } from "@nestjs/testing";
import { Types } from "mongoose";
import { TournamentTradeService } from "./tournament-trade.service";

const TOURNAMENT_ID = new Types.ObjectId();

function buildRound(name: string) {
  return { _id: new Types.ObjectId(), name };
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    logo: "logo-key",
    coach: { _id: new Types.ObjectId(), name: "Giovanni", auth0Id: "auth0|giovanni" },
    pickLog: [],
    ...overrides,
  };
  const primaryCoach = overrides.primaryCoach ?? team.coach;
  return {
    ...team,
    primaryCoach,
    coaches: overrides.coaches ?? (primaryCoach ? [primaryCoach] : []),
  } as any;
}

function buildTrade(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    side1: { team: new Types.ObjectId(), pokemon: [], tradePoints: 0 },
    side2: { team: new Types.ObjectId(), pokemon: [], tradePoints: 0 },
    timestamp: new Date(),
    activeRound: 0,
    status: "APPROVED",
    agreedAt: new Date(),
    ...overrides,
  } as any;
}

function buildTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: TOURNAMENT_ID.toString(),
    owner: "auth0|owner",
    staff: [],
    phase: "matches",
    rounds: [buildRound("Week 1"), buildRound("Week 2")],
    currentRoundIndex: 0,
    trades: [],
    tradesVersion: 0,
    tradePointLimit: undefined,
    stages: [],
    draftCount: { min: 1, max: 3 },
    tradeSettings: { teams: true, freeAgents: true, approvedBy: "organizers" },
    ...overrides,
  } as any;
}

describe("TournamentTradeService", () => {
  const events = { emit: jest.fn() };
  let teamRepo: jest.Mocked<TeamRepository>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let matchupRepo: { hasPlayedInRounds: jest.Mock };
  let service: TournamentTradeService;

  beforeEach(async () => {
    events.emit.mockReset();
    teamRepo = {
      findManyByIds: jest.fn().mockResolvedValue([]),
      findByIdOrNull: jest.fn().mockResolvedValue(null),
      findIdsBySlugs: jest.fn().mockResolvedValue([]),
      countInTournament: jest.fn(
        async (_tournamentId: string, ids: string[]) => ids.length,
      ),
    } as unknown as jest.Mocked<TeamRepository>;

    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(buildTournament()),
      pushTrade: jest.fn().mockResolvedValue(true),
      resolvePendingTrade: jest.fn().mockResolvedValue(true),
      pullPendingTrade: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<HostedTournamentRepository>;

    tierListRepo = {
      findForTournament: jest
        .fn()
        .mockRejectedValue(new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND)),
    } as unknown as jest.Mocked<TierListRepository>;

    draftRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      findPoolsOfTeams: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;

    matchupRepo = { hasPlayedInRounds: jest.fn().mockResolvedValue(false) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TournamentTradeService,
        { provide: TeamRepository, useValue: teamRepo },
        { provide: HostedTournamentRepository, useValue: tournamentRepo },
        { provide: TierListRepository, useValue: tierListRepo },
        { provide: DraftRepository, useValue: draftRepo },
        { provide: LeagueMatchupRepository, useValue: matchupRepo },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();

    service = moduleRef.get(TournamentTradeService);
  });

  function withRoster(pokemonId: string, overrides: Record<string, unknown> = {}) {
    const team = buildTeam({
      pickLog: [{ pokemon: { id: pokemonId }, addons: undefined }],
      ...overrides,
    });
    teamRepo.findByIdOrNull.mockResolvedValue(team);
    teamRepo.findManyByIds.mockResolvedValue([team]);
    return team;
  }

  const tradeDto = (overrides: Record<string, unknown> = {}) =>
    ({
      side1: { team: undefined, pokemon: [], tradePoints: 0 },
      side2: { team: undefined, pokemon: [], tradePoints: 0 },
      roundIndex: 0,
      ...overrides,
    }) as any;

  describe("createTrade", () => {
    it("refuses a trade while one of its teams' pools is still drafting", async () => {
      const team = withRoster("pikachu");
      draftRepo.findPoolsOfTeams.mockResolvedValue([
        { name: "Pool B", status: "IN_PROGRESS" },
      ] as never);

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
              tradePoints: 0,
            },
          }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
        details: expect.objectContaining({ reason: "Pool B is still drafting." }),
      });
      expect(tournamentRepo.pushTrade).not.toHaveBeenCalled();
    });

    it("refuses a trade once the tournament is completed", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "completed" }),
      );

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: { team: team._id.toString(), pokemon: [], tradePoints: 0 },
          }),
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
    });

    it("approves an organizer's trade immediately, pinned to the round's id", async () => {
      const team = withRoster("pikachu");
      const tournament = buildTournament();
      tournamentRepo.findBySlug.mockResolvedValue(tournament);

      const result = await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|owner",
        tradeDto({
          roundIndex: 1,
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: false }],
            tradePoints: 0,
          },
        }),
      );

      expect(result.status).toBe("APPROVED");
      const written = tournamentRepo.pushTrade.mock.calls[0][2] as any;
      expect(written).toMatchObject({
        status: "APPROVED",
        activeRoundId: tournament.rounds[1]._id,
      });
      expect(written.activeRound).toBeUndefined();
      expect(events.emit).toHaveBeenCalledWith(
        "tournament.trade.approved",
        expect.objectContaining({ roundIndex: 1 }),
      );
    });

    it("holds a coach's own trade for approval", async () => {
      const team = withRoster("pikachu", {
        coach: { _id: new Types.ObjectId(), name: "Ash", auth0Id: "auth0|ash" },
      });

      const result = await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|ash",
        tradeDto({
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: false }],
            tradePoints: 0,
          },
        }),
      );

      expect(result.status).toBe("PENDING");
      const written = tournamentRepo.pushTrade.mock.calls[0][2] as any;
      expect(written).toMatchObject({ submittedBy: "auth0|ash" });
      expect(written.resolvedBy).toBeUndefined();
    });

    it("records the organizer as both submitter and resolver", async () => {
      const team = withRoster("pikachu");

      await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|owner",
        tradeDto({
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: false }],
            tradePoints: 0,
          },
        }),
      );

      expect(tournamentRepo.pushTrade.mock.calls[0][2]).toMatchObject({
        submittedBy: "auth0|owner",
        resolvedBy: "auth0|owner",
      });
    });

    it("rejects a coach filing a trade for someone else's team", async () => {
      const team = withRoster("pikachu");

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|stranger",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [],
              tradePoints: 0,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "AUTH-002" });
    });

    it("rejects a round outside the tournament's axis", async () => {
      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({ roundIndex: 5 }),
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("refuses a side whose team belongs to another tournament", async () => {
      const team = withRoster("pikachu");
      teamRepo.countInTournament.mockResolvedValue(1);

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
              tradePoints: 0,
            },
            side2: {
              team: new Types.ObjectId().toString(),
              pokemon: [],
              tradePoints: 0,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "LR-TEAM-001" });
      expect(tournamentRepo.pushTrade).not.toHaveBeenCalled();
    });

    it("rejects offering a Pokemon the team does not hold", async () => {
      const team = withRoster("pikachu");

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "mewtwo", tera: false }],
              tradePoints: 0,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "SPC-001" });
    });

    it("rejects a trade that would exceed the trade point limit", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          tradePointLimit: 5,
          trades: [
            buildTrade({
              side1: { team: team._id, pokemon: [], tradePoints: 4 },
            }),
          ],
        }),
      );

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
              tradePoints: 2,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("pushes the new trade at the version it was validated against", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [buildTrade()], tradesVersion: 4 }),
      );

      await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|owner",
        tradeDto({
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: false }],
            tradePoints: 0,
          },
        }),
      );

      expect(tournamentRepo.pushTrade).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        4,
        expect.objectContaining({ status: "APPROVED" }),
      );
    });

    it("retries against fresh state when the trades changed underneath", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug
        .mockResolvedValueOnce(buildTournament({ tradesVersion: 0 }))
        .mockResolvedValueOnce(buildTournament({ tradesVersion: 1 }));
      tournamentRepo.pushTrade
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      const result = await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|owner",
        tradeDto({
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: false }],
            tradePoints: 0,
          },
        }),
      );

      expect(result.status).toBe("APPROVED");
      expect(tournamentRepo.pushTrade.mock.calls.map((call) => call[1])).toEqual(
        [0, 1],
      );
    });

    it("refuses on retry when a concurrent trade used up the point limit", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug
        .mockResolvedValueOnce(buildTournament({ tradePointLimit: 5 }))
        .mockResolvedValueOnce(
          buildTournament({
            tradePointLimit: 5,
            tradesVersion: 1,
            trades: [
              buildTrade({
                side1: { team: team._id, pokemon: [], tradePoints: 4 },
              }),
            ],
          }),
        );
      tournamentRepo.pushTrade.mockResolvedValueOnce(false);

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
              tradePoints: 2,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
      expect(tournamentRepo.pushTrade).toHaveBeenCalledTimes(1);
    });

    it("gives up with STG-009 when every attempt conflicts", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.pushTrade.mockResolvedValue(false);

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|owner",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
              tradePoints: 0,
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "STG-009" });
      expect(tournamentRepo.pushTrade).toHaveBeenCalledTimes(3);
    });

    it("records a tera pick as the Tera Captain add-on", async () => {
      const team = withRoster("pikachu");

      await service.createTrade(
        "league-1",
        "tournament-1",
        "auth0|owner",
        tradeDto({
          side1: {
            team: team._id.toString(),
            pokemon: [{ id: "pikachu", tera: true }],
            tradePoints: 0,
          },
        }),
      );

      const written = tournamentRepo.pushTrade.mock.calls[0][2] as any;
      expect(written.side1.pokemon[0].addons).toEqual(["Tera Captain"]);
    });
  });

  describe("trades between two coaches", () => {
    const poolId = new Types.ObjectId();
    const entry = (id: string) => ({ pokemon: { id }, addons: undefined });
    const coachOf = (name: string) => ({
      _id: new Types.ObjectId(),
      name,
      auth0Id: `auth0|${name}`,
    });
    const costs: Record<string, number> = { pikachu: 4, gengar: 10, mew: 6 };

    function field(
      tradeSettings: Record<string, unknown> = {},
      overrides: Record<string, unknown> = {},
    ) {
      const ash = buildTeam({
        teamName: "Ash",
        coach: coachOf("ash"),
        draftId: poolId,
        pickLog: [entry("pikachu")],
      });
      const misty = buildTeam({
        teamName: "Misty",
        coach: coachOf("misty"),
        draftId: poolId,
        pickLog: [entry("gengar")],
      });
      const teams = [ash, misty];
      teamRepo.findManyByIds.mockImplementation(async (ids: any[]) =>
        teams.filter((team) => ids.map(String).includes(team._id.toString())),
      );
      teamRepo.findByIdOrNull.mockImplementation(
        async (id: any) =>
          teams.find((team) => team._id.toString() === id.toString()) ?? null,
      );
      (teamRepo as any).findAllByTournament = jest.fn().mockResolvedValue(teams);
      tierListRepo.findForTournament.mockResolvedValue({
        pokemon: new Map(Object.keys(costs).map((id) => [id, { tierId: "t" }])),
        getPokemonCost: (id: string) => costs[id],
        getPokemonTier: () => undefined,
        hasPokemon: (id: string) => id in costs,
        getTierById: () => ({ name: "Tier" }),
        isDraftable: (id: string) => id in costs,
      } as any);
      const tournament = buildTournament({
        tradeSettings: {
          teams: true,
          freeAgents: true,
          approvedBy: "organizers",
          ...tradeSettings,
        },
        ...overrides,
      });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);
      return { ash, misty, tournament };
    }

    const propose = (
      sub: string,
      from: any,
      to: any,
      give: string,
      take: string,
      extra: Record<string, unknown> = {},
    ) =>
      service.createTrade(
        "league-1",
        "tournament-1",
        sub,
        tradeDto({
          side1: { team: from._id.toString(), pokemon: [{ id: give }] },
          side2: { team: to?._id.toString(), pokemon: [{ id: take }] },
          ...extra,
        }),
      );

    const pending = (ash: any, misty: any, overrides = {}) =>
      buildTrade({
        side1: { team: ash._id, pokemon: [{ id: "pikachu" }] },
        side2: { team: misty._id, pokemon: [{ id: "gengar" }] },
        status: "PENDING",
        proposedBy: ash._id,
        agreedAt: undefined,
        ...overrides,
      });

    const answer = (trade: any, sub: string, accept: boolean) =>
      service.answerTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        sub,
        accept,
      );

    it("waits for the other coach, even when an organizer proposes it as a coach", async () => {
      const { ash, misty } = field({}, { owner: "auth0|ash" });
      const result = await propose(
        "auth0|ash",
        ash,
        misty,
        "pikachu",
        "gengar",
        { asCoach: true },
      );
      expect(result).toMatchObject({
        status: "PENDING",
        awaitingTeamId: misty._id.toString(),
      });
      expect(tournamentRepo.pushTrade.mock.calls[0][2]).toMatchObject({
        proposedBy: ash._id,
      });
    });

    it("won't let organizers approve before the other coach agrees", async () => {
      const { ash, misty } = field();
      const trade = pending(ash, misty);
      field({}, { trades: [trade] });
      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "APPROVED" },
        ),
      ).rejects.toMatchObject({ code: "STG-011" });
    });

    it("sends an agreed trade on to the organizers", async () => {
      const { ash, misty, tournament } = field();
      const trade = pending(ash, misty);
      tournament.trades = [trade];
      await expect(answer(trade, "auth0|ash", true)).rejects.toMatchObject({
        code: "AUTH-002",
      });
      await expect(answer(trade, "auth0|misty", true)).resolves.toMatchObject({
        status: "PENDING",
      });
      expect(tournamentRepo.resolvePendingTrade.mock.calls[0][3]).toMatchObject({
        status: "PENDING",
        agreedAt: expect.any(Date),
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it("finishes an agreed trade when only coaches decide", async () => {
      const { ash, misty, tournament } = field({ approvedBy: "coaches" });
      const trade = pending(ash, misty);
      tournament.trades = [trade];
      await expect(answer(trade, "auth0|misty", true)).resolves.toMatchObject({
        status: "APPROVED",
      });
      await expect(answer(trade, "auth0|misty", false)).resolves.toMatchObject({
        status: "REJECTED",
      });
    });

    it("holds coaches to the roster rules when nobody else checks", async () => {
      const refused = (code = "STG-013") => ({ code });
      const over = field({ approvedBy: "coaches" }, { pointTotal: 8 });
      await expect(
        propose("auth0|ash", over.ash, over.misty, "pikachu", "gengar"),
      ).rejects.toMatchObject(refused());

      const { ash } = field({ approvedBy: "coaches" });
      await expect(
        propose("auth0|ash", ash, null, "pikachu", "mew"),
      ).resolves.toMatchObject({ status: "APPROVED" });
      await expect(
        propose("auth0|ash", ash, null, "pikachu", "gengar"),
      ).rejects.toMatchObject(refused());
      await expect(
        propose("auth0|ash", ash, null, "pikachu", "missingno"),
      ).rejects.toMatchObject(refused());

      matchupRepo.hasPlayedInRounds.mockResolvedValue(true);
      await expect(
        propose("auth0|ash", ash, null, "pikachu", "mew"),
      ).rejects.toMatchObject(refused());
    });

    it("refuses coaches a kind that is off, but not organizers", async () => {
      const { ash, misty } = field({ teams: false, freeAgents: false });
      await expect(
        propose("auth0|ash", ash, misty, "pikachu", "gengar"),
      ).rejects.toMatchObject({ code: "STG-012" });
      await expect(
        propose("auth0|ash", ash, null, "pikachu", "mew"),
      ).rejects.toMatchObject({ code: "STG-012" });
      await expect(
        propose("auth0|owner", ash, misty, "pikachu", "gengar"),
      ).resolves.toMatchObject({ status: "APPROVED" });
    });

    it("shows an unanswered offer only to its coaches and the organizers", async () => {
      const { ash, misty, tournament } = field();
      tournament.trades = [pending(ash, misty)];
      const seenBy = async (sub?: string) =>
        (await service.getTrades("league-1", "tournament-1", undefined, sub))
          .rounds[0].trades.length;
      expect(await seenBy()).toBe(0);
      expect(await seenBy("auth0|misty")).toBe(1);
      expect(await seenBy("auth0|owner")).toBe(1);
    });
  });

  describe("updateTrade", () => {
    it("rejects a non-organizer", async () => {
      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          new Types.ObjectId().toString(),
          "auth0|stranger",
          { status: "APPROVED" },
        ),
      ).rejects.toMatchObject({ code: "AUTH-002" });
    });

    it("rejects a trade that is not pending", async () => {
      const trade = buildTrade({ status: "APPROVED" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "APPROVED" },
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("writes a rejection through", async () => {
      const trade = buildTrade({ status: "PENDING" });
      const tournament = buildTournament({ trades: [trade] });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);

      const result = await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { status: "REJECTED" },
      );

      expect(result).toMatchObject({ status: "REJECTED" });
      const [, version, tradeId, patch] =
        tournamentRepo.resolvePendingTrade.mock.calls[0];
      expect(version).toBe(0);
      expect(tradeId.toString()).toBe(trade._id.toString());
      expect(patch).toEqual({
        status: "REJECTED",
        activeRoundId: tournament.rounds[0]._id,
        resolvedBy: "auth0|owner",
      });
    });

    it("leaves a still-pending trade unresolved when only its round moves", async () => {
      const trade = buildTrade({ status: "PENDING", submittedBy: "auth0|ash" });
      const tournament = buildTournament({ trades: [trade] });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);

      await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { activeRound: 1 },
      );

      expect(tournamentRepo.resolvePendingTrade.mock.calls[0][3]).toEqual({
        status: "PENDING",
        activeRoundId: tournament.rounds[1]._id,
      });
    });

    it("keeps a pinned trade on its round after a round is inserted ahead of it", async () => {
      const inserted = buildRound("Bye Week");
      const week1 = buildRound("Week 1");
      const week2 = buildRound("Week 2");
      const trade = buildTrade({
        status: "PENDING",
        activeRound: undefined,
        activeRoundId: week1._id,
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [inserted, week1, week2], trades: [trade] }),
      );

      const result = await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { status: "REJECTED" },
      );

      expect(result.activeRound).toBe(1);
      expect(tournamentRepo.resolvePendingTrade.mock.calls[0][3]).toMatchObject(
        { activeRoundId: week1._id },
      );
    });

    it("refuses on retry once a concurrent decision resolved the trade", async () => {
      const trade = buildTrade({ status: "PENDING" });
      tournamentRepo.findBySlug
        .mockResolvedValueOnce(buildTournament({ trades: [trade] }))
        .mockResolvedValueOnce(
          buildTournament({
            tradesVersion: 1,
            trades: [{ ...trade, status: "APPROVED" }],
          }),
        );
      tournamentRepo.resolvePendingTrade.mockResolvedValueOnce(false);

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "REJECTED" },
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
      expect(tournamentRepo.resolvePendingTrade).toHaveBeenCalledTimes(1);
    });

    it("moves a pending trade to another round", async () => {
      const trade = buildTrade({ status: "PENDING", activeRound: 0 });
      const tournament = buildTournament({ trades: [trade] });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);

      const result = await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { activeRound: 1 },
      );

      expect(result).toMatchObject({ activeRound: 1, status: "PENDING" });
      expect(tournamentRepo.resolvePendingTrade.mock.calls[0][3]).toMatchObject(
        { activeRoundId: tournament.rounds[1]._id, status: "PENDING" },
      );
    });

    it("rejects a round outside the tournament's axis", async () => {
      const trade = buildTrade({ status: "PENDING" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { activeRound: 7 },
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("rejects an empty edit", async () => {
      const trade = buildTrade({ status: "PENDING" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          {},
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("approves at the round it is moved to", async () => {
      const team = withRoster("pikachu");
      const trade = buildTrade({
        status: "PENDING",
        activeRound: 0,
        side1: { team: team._id, pokemon: [{ id: "pikachu" }], tradePoints: 0 },
        side2: { team: undefined, pokemon: [], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      const result = await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { status: "APPROVED", activeRound: 1 },
      );

      expect(result).toMatchObject({ status: "APPROVED", activeRound: 1 });
    });

    it("won't approve while a pool in the trade is still drafting", async () => {
      const team = withRoster("pikachu");
      const trade = buildTrade({
        status: "PENDING",
        side1: { team: team._id, pokemon: [{ id: "pikachu" }], tradePoints: 0 },
        side2: { team: undefined, pokemon: [], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "drafting", trades: [trade] }),
      );
      draftRepo.findPoolsOfTeams.mockResolvedValue([
        { name: "Pool A", status: "PAUSED" },
      ] as never);

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "APPROVED" },
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
      expect(tournamentRepo.resolvePendingTrade).not.toHaveBeenCalled();
    });

    it("approves a pending trade whose roster still holds up", async () => {
      const team = withRoster("pikachu");
      const trade = buildTrade({
        status: "PENDING",
        side1: {
          team: team._id,
          pokemon: [{ id: "pikachu" }],
          tradePoints: 0,
        },
        side2: { team: undefined, pokemon: [], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await service.updateTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
        { status: "APPROVED" },
      );

      expect(tournamentRepo.resolvePendingTrade.mock.calls[0][3].status).toBe(
        "APPROVED",
      );
    });

    it("rejects approving a trade that went stale behind another", async () => {
      const team = withRoster("mewtwo");
      const trade = buildTrade({
        status: "PENDING",
        side1: {
          team: team._id,
          pokemon: [{ id: "pikachu" }],
          tradePoints: 0,
        },
        side2: { team: undefined, pokemon: [], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "APPROVED" },
        ),
      ).rejects.toMatchObject({ code: "SPC-001" });
    });

    it("does not count the trade against its own point limit", async () => {
      const team = withRoster("pikachu");
      const trade = buildTrade({
        status: "PENDING",
        side1: {
          team: team._id,
          pokemon: [{ id: "pikachu" }],
          tradePoints: 5,
        },
        side2: { team: undefined, pokemon: [], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ tradePointLimit: 5, trades: [trade] }),
      );

      await expect(
        service.updateTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
          { status: "APPROVED" },
        ),
      ).resolves.toBeDefined();
    });
  });

  describe("withdrawTrade", () => {
    it("lets a coach withdraw their own pending trade", async () => {
      const team = withRoster("pikachu", {
        coach: { _id: new Types.ObjectId(), name: "Giovanni", auth0Id: "auth0|giovanni" },
      });
      const trade = buildTrade({
        status: "PENDING",
        side1: { team: team._id, pokemon: [{ id: "pikachu" }], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await service.withdrawTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|giovanni",
      );

      expect(tournamentRepo.pullPendingTrade).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        0,
        trade._id,
      );
    });

    it("lets an organizer withdraw any pending trade", async () => {
      const trade = buildTrade({ status: "PENDING" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await service.withdrawTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
      );

      expect(tournamentRepo.pullPendingTrade).toHaveBeenCalledTimes(1);
    });

    it("pulls only the withdrawn trade", async () => {
      const trade = buildTrade({ status: "PENDING" });
      const other = buildTrade({ status: "APPROVED" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade, other] }),
      );

      await service.withdrawTrade(
        "league-1",
        "tournament-1",
        trade._id.toString(),
        "auth0|owner",
      );

      expect(tournamentRepo.pullPendingTrade.mock.calls[0][2]).toBe(trade._id);
    });

    it("refuses on retry once a concurrent approval resolved the trade", async () => {
      const trade = buildTrade({ status: "PENDING" });
      tournamentRepo.findBySlug
        .mockResolvedValueOnce(buildTournament({ trades: [trade] }))
        .mockResolvedValueOnce(
          buildTournament({
            tradesVersion: 1,
            trades: [{ ...trade, status: "APPROVED" }],
          }),
        );
      tournamentRepo.pullPendingTrade.mockResolvedValueOnce(false);

      await expect(
        service.withdrawTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });

    it("rejects a coach who is not a party to the trade", async () => {
      const team = withRoster("pikachu");
      const trade = buildTrade({
        status: "PENDING",
        side1: { team: team._id, pokemon: [{ id: "pikachu" }], tradePoints: 0 },
      });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.withdrawTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|stranger",
        ),
      ).rejects.toMatchObject({ code: "AUTH-002" });
    });

    it("rejects withdrawing a trade that is already resolved", async () => {
      const trade = buildTrade({ status: "APPROVED" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [trade] }),
      );

      await expect(
        service.withdrawTrade(
          "league-1",
          "tournament-1",
          trade._id.toString(),
          "auth0|owner",
        ),
      ).rejects.toMatchObject({ code: "STG-002" });
    });
  });

  describe("duplicate pending trades", () => {
    it("refuses a coach's trade that is already waiting for approval", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              status: "PENDING",
              side1: { team: team._id, pokemon: [{ id: "pikachu" }] },
              side2: { team: undefined, pokemon: [{ id: "eevee" }] },
            }),
          ],
        }),
      );

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|giovanni",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
            },
            side2: { pokemon: [{ id: "eevee", tera: false }] },
          }),
        ),
      ).rejects.toMatchObject({ code: "STG-010" });
      expect(tournamentRepo.pushTrade).not.toHaveBeenCalled();
    });

    it("accepts the same trade again once the earlier one was rejected", async () => {
      const team = withRoster("pikachu");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              status: "REJECTED",
              side1: { team: team._id, pokemon: [{ id: "pikachu" }] },
              side2: { team: undefined, pokemon: [{ id: "eevee" }] },
            }),
          ],
        }),
      );

      await expect(
        service.createTrade(
          "league-1",
          "tournament-1",
          "auth0|giovanni",
          tradeDto({
            side1: {
              team: team._id.toString(),
              pokemon: [{ id: "pikachu", tera: false }],
            },
            side2: { pokemon: [{ id: "eevee", tera: false }] },
          }),
        ),
      ).resolves.toMatchObject({ status: "PENDING" });
    });
  });

  describe("getTrades", () => {
    it("shows a rejected trade only to its coaches and organizers", async () => {
      const coach = { _id: new Types.ObjectId(), auth0Id: "auth0|coach-a" };
      const team = buildTeam({ teamName: "A", coaches: [coach] });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              status: "REJECTED",
              side1: { team: team._id, pokemon: [], tradePoints: 0 },
              side2: { team: undefined, pokemon: [], tradePoints: 0 },
            }),
          ],
        }),
      );
      teamRepo.findManyByIds.mockResolvedValue([team]);

      const countFor = async (sub?: string) =>
        (await service.getTrades("league-1", "tournament-1", undefined, sub))
          .rounds[0].trades.length;

      expect(await countFor()).toBe(0);
      expect(await countFor("auth0|stranger")).toBe(0);
      expect(await countFor("auth0|coach-a")).toBe(1);
      expect(await countFor("auth0|owner")).toBe(1);
    });

    it("hides traded Pokémon of a blind pool from outsiders but not from the trading coaches or organizers", async () => {
      const pool = {
        _id: new Types.ObjectId(),
        picksVisibleTo: "ownTeam",
        status: "IN_PROGRESS",
      };
      const coach = { _id: new Types.ObjectId(), auth0Id: "auth0|coach-a" };
      const teamA = buildTeam({ teamName: "A", draftId: pool._id, coaches: [coach] });
      const teamB = buildTeam({ teamName: "B", draftId: pool._id });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              activeRound: 0,
              side1: { team: teamA._id, pokemon: [{ id: "pikachu" }] },
              side2: { team: teamB._id, pokemon: [{ id: "eevee" }] },
            }),
          ],
        }),
      );
      teamRepo.findManyByIds.mockResolvedValue([teamA, teamB]);
      draftRepo.findAllByTournament.mockResolvedValue([pool] as any);

      const idsFor = async (sub?: string) => {
        const trade = (
          await service.getTrades("league-1", "tournament-1", undefined, sub)
        ).rounds[0].trades[0] as any;
        return [trade.side1.pokemon.length, trade.side2.pokemon.length];
      };

      expect(await idsFor()).toEqual([0, 0]);
      expect(await idsFor("auth0|stranger")).toEqual([0, 0]);
      expect(await idsFor("auth0|coach-a")).toEqual([1, 1]);
      expect(await idsFor("auth0|owner")).toEqual([1, 1]);
    });

    it("buckets each trade into its tournament round", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              activeRound: 1,
              side1: {
                team: teamA._id,
                pokemon: [{ id: "pikachu" }],
                tradePoints: 2,
              },
              side2: { team: teamB._id, pokemon: [], tradePoints: 0 },
            }),
          ],
        }),
      );
      teamRepo.findManyByIds.mockResolvedValue([teamA, teamB]);

      const result = await service.getTrades("league-1", "tournament-1");

      expect(result.rounds[0].trades).toEqual([]);
      expect(result.rounds[1].trades).toHaveLength(1);
      expect(result.tradePoints.byTeam).toEqual([
        { teamId: teamA._id.toString(), teamName: "A", spent: 2 },
        { teamId: teamB._id.toString(), teamName: "B", spent: 0 },
      ]);
    });

    it("tags each traded pick with its tier and cost", async () => {
      const team = buildTeam({ teamName: "A" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              side1: {
                team: team._id,
                pokemon: [{ id: "pikachu" }],
                tradePoints: 0,
              },
              side2: { team: undefined, pokemon: [], tradePoints: 0 },
            }),
          ],
        }),
      );
      teamRepo.findManyByIds.mockResolvedValue([team]);
      tierListRepo.findForTournament.mockResolvedValue({
        pokemon: new Map([["pikachu", { tierId: tierId("B") }]]),
        getPokemonTier: jest.fn().mockReturnValue({ name: "B" }),
        hasPokemon: jest.fn().mockReturnValue(true),
        getPokemonCost: jest.fn().mockReturnValue(12),
      } as any);

      const result = await service.getTrades("league-1", "tournament-1");

      expect((result.rounds[0].trades[0] as any).side1.pokemon[0]).toMatchObject(
        { id: "pikachu", tier: "B", cost: 12 },
      );
    });

    it("drops a trade whose round is outside the axis", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ trades: [buildTrade({ activeRound: 9 })] }),
      );

      const result = await service.getTrades("league-1", "tournament-1");

      expect(result.rounds.every((r) => r.trades.length === 0)).toBe(true);
    });

    it("buckets a pinned trade by its round id, not its stored index", async () => {
      const week1 = buildRound("Week 1");
      const week2 = buildRound("Week 2");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          rounds: [week1, week2],
          trades: [buildTrade({ activeRound: 0, activeRoundId: week2._id })],
        }),
      );

      const result = await service.getTrades("league-1", "tournament-1");

      expect(result.rounds[0].trades).toHaveLength(0);
      expect(result.rounds[1].trades).toEqual([
        expect.objectContaining({ activeRound: 1 }),
      ]);
    });

    it("drops a trade whose round id no longer exists", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [buildTrade({ activeRoundId: new Types.ObjectId() })],
        }),
      );

      const result = await service.getTrades("league-1", "tournament-1");

      expect(result.rounds.every((r) => r.trades.length === 0)).toBe(true);
    });

    it("filters to trades involving the given team", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const teamC = buildTeam({ teamName: "C" });
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          trades: [
            buildTrade({
              side1: { team: teamA._id, pokemon: [], tradePoints: 0 },
              side2: { team: teamB._id, pokemon: [], tradePoints: 0 },
            }),
            buildTrade({
              side1: { team: teamB._id, pokemon: [], tradePoints: 0 },
              side2: { team: teamC._id, pokemon: [], tradePoints: 0 },
            }),
          ],
        }),
      );
      teamRepo.findManyByIds.mockResolvedValue([teamA, teamB, teamC]);
      teamRepo.findIdsBySlugs.mockResolvedValue([teamA._id]);

      const result = await service.getTrades(
        "league-1",
        "tournament-1",
        "team-a-slug",
      );

      expect(teamRepo.findIdsBySlugs).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        ["team-a-slug"],
      );
      expect(result.rounds[0].trades).toHaveLength(1);
    });
  });
});
