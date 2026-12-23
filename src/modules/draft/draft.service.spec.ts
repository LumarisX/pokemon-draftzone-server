jest.mock("agenda", () => ({}));

import { TransactionRunner } from "@core/database/transaction-runner";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  DraftCount,
  Tier,
  TierList,
  TierListPokemon,
} from "@modules/tier-list/tier-list.domain";
import { tierId } from "../tier-list/tier-list.test-ids";
import { Types } from "mongoose";
import { getLatestRoster } from "../stage/domain/roster";
import {
  calculatePokemonStandings,
  calculateTeamStandings,
} from "../stage/domain/standings";
import { DiscordService } from "../discord/discord.service";
import { LeagueMatchupRepository } from "../matchup/sub-modules/league-matchup/league-matchup.repository";
import { StageRepository } from "../stage/stage.repository";
import { TeamRepository } from "../team/team.repository";
import { TournamentLogWriter } from "../tournament-log/tournament-log.writer";
import { getCurrentPickingTeam, getDraftOrder } from "./domain/pick-order";
import { owedPicks } from "./domain/tier-cost";
import { getDraftDetails, isCoach } from "./domain/team-summary";
import { DraftEngineService } from "./draft-engine.service";
import { DraftDto, SetPicksDto, UpdatePoolRulesDto } from "./draft.dto";
import { DraftRepository } from "./draft.repository";
import { DraftService } from "./draft.service";

jest.mock("./domain/team-summary", () => ({
  getDraftDetails: jest.fn(),
  isCoach: jest.fn(),
}));
jest.mock("./domain/pick-order", () => ({
  getDraftOrder: jest.fn(),
  getCurrentPickingTeam: jest.fn(),
  isPreDraftStatus: (status: string) => status === "PRE_DRAFT",
  orderHidden: jest.requireActual("./domain/pick-order").orderHidden,}));
jest.mock("./domain/tier-cost", () => ({
  ...jest.requireActual("./domain/tier-cost"),
  owedPicks: jest.fn().mockReturnValue([]),
}));
jest.mock("../stage/domain/roster", () => ({
  getLatestRoster: jest.fn(),
  getRosterByRound: jest.fn(),
}));
jest.mock("../stage/domain/standings", () => ({
  calculateTeamStandings: jest.fn(),
  calculatePokemonStandings: jest.fn(),
}));

const mockedGetDraftDetails = getDraftDetails as jest.Mock;
const mockedIsCoach = isCoach as jest.Mock;
const mockedGetDraftOrder = getDraftOrder as jest.Mock;
const mockedGetCurrentPickingTeam = getCurrentPickingTeam as jest.Mock;
const mockedOwedPicks = owedPicks as jest.Mock;
const mockedGetLatestRoster = getLatestRoster as jest.Mock;
const mockedCalculateDivisionTeamStandings = calculateTeamStandings as jest.Mock;
const mockedCalculateDivisionPokemonStandings = calculatePokemonStandings as jest.Mock;

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map([["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })]]),
    tiers: [new Tier({ id: tierId("S"), name: "S", cost: 10 })],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

function buildTournament(overrides: Record<string, unknown> = {}) {
  const tierList = (overrides.tierList as TierList | undefined) ?? buildTierList();
  return {
    id: "tournament-1",
    owner: "auth0|owner",
    staff: [],
    tierList,
    draftCount: new DraftCount({ min: 1, max: 2 }),
    pointTotal: undefined,
    tierRequirements: [],
    ...overrides,
  } as any;
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    status: "approved",
    coach: { name: "Ash", auth0Id: "auth0|coach-1", timezone: "America/Los_Angeles" },
    pickLog: [],
    picks: [],
    logo: undefined,
    save: jest.fn().mockResolvedValue(undefined),
    populate: jest.fn().mockImplementation(function (this: any) {
      return Promise.resolve(this);
    }),
    ...overrides,
  };
  const seat = (overrides.primaryCoach ?? team.coach) as
    | Record<string, unknown>
    | undefined;
  const primaryCoach = seat
    ? { _id: new Types.ObjectId(), ...seat }
    : undefined;
  return {
    ...team,
    coach: primaryCoach,
    primaryCoach,
    coaches: overrides.coaches ?? (primaryCoach ? [primaryCoach] : []),
  } as any;
}

function buildDraft(overrides: Record<string, unknown> = {}) {
  return {
    tournamentId: new Types.ObjectId(),
    teams: [],
    orderProgression: "snake",
    counter: 0,
    ...overrides,
  } as any;
}

describe("DraftService", () => {
  let draftRepo: jest.Mocked<DraftRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let stageRepo: jest.Mocked<StageRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let draftEngine: jest.Mocked<DraftEngineService>;
  let discordService: jest.Mocked<DiscordService>;
  let transactions: { run: jest.Mock };
  let logWriter: { record: jest.Mock };
  let service: DraftService;

  beforeEach(() => {
    draftRepo = {
      draftPositions: jest.fn().mockResolvedValue(new Map()),
      findTournament: jest.fn(),
      findDraft: jest.fn(),
      findTeamInDraftOrThrow: jest.fn(),
      findAllByTournament: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      savePoolRules: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DraftRepository>;
    matchupRepo = {
      findByStage: jest.fn(),
      findByStages: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;
    stageRepo = {
      findById: jest.fn(),
      findBySlug: jest.fn(),
      findAllByTournament: jest.fn(),
      teamIdsInSeedOrder: jest.fn().mockReturnValue([]),
    } as unknown as jest.Mocked<StageRepository>;
    teamRepo = {
      findManyByIds: jest.fn(),
      findAllByDraft: jest.fn().mockResolvedValue([]),
      findAllByTournament: jest.fn().mockResolvedValue([]),
      updatePicks: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;
    draftEngine = {
      draftPokemon: jest.fn(),
      batchDraftPokemon: jest.fn(),
      setDraftState: jest.fn(),
      skipCurrentPick: jest.fn(),
      autoDraftFromQueueIfOnClock: jest.fn(),
      cancelScheduledJobs: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DraftEngineService>;
    discordService = {
      findTargetProblems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DiscordService>;
    transactions = {
      run: jest.fn((work: () => Promise<unknown>) => work()),
    };
    logWriter = { record: jest.fn().mockResolvedValue(undefined) };
    service = new DraftService(
      draftRepo,
      matchupRepo,
      stageRepo,
      teamRepo,
      draftEngine,
      discordService,
      transactions as unknown as TransactionRunner,
      logWriter as unknown as TournamentLogWriter,
    );
  });

  describe("getDetails", () => {
    it("loads context and delegates to getDraftDetails", async () => {
      const tournament = buildTournament();
      const draft = buildDraft();
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      const details = { poolName: "Spring Draft" };
      mockedGetDraftDetails.mockResolvedValue(details);

      const result = await service.getDetails("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(draftRepo.findTournament).toHaveBeenCalledWith("league-1", "tournament-1");
      expect(draftRepo.findDraft).toHaveBeenCalledWith(tournament, "draft-1");
      expect(mockedGetDraftDetails).toHaveBeenCalledWith(tournament, draft, "auth0|sub");
      expect(result).toBe(details);
    });
  });

  describe("getPicks", () => {
    it("resolves each pick's name and tier without exposing who made it", async () => {
      const tournament = buildTournament();
      const team = buildTeam({
        pickLog: [
          {
            pokemon: { id: "pikachu" },
            addons: ["Tera Captain"],
            timestamp: new Date("2026-01-01"),
            picker: { auth0Id: "auth0|coach-1" },
          },
        ],
      });
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      const result = await service.getPicks("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(team.populate).not.toHaveBeenCalled();
      expect(result).toEqual([
        {
          name: "Team Rocket",
          id: team._id.toString(),
          picks: [
            {
              pokemon: {
                id: "pikachu",
                name: "Pikachu",
                tier: new Tier({ id: tierId("S"), name: "S", cost: 10 }),
                capt: { tera: true },
              },
              timestamp: team.pickLog[0].timestamp,
            },
          ],
          picksHidden: false,
          pickCount: 1,
        },
      ]);
    });

    it("serves picks to signed-out viewers", async () => {
      const tournament = buildTournament();
      const team = buildTeam({
        pickLog: [{ pokemon: { id: "pikachu" }, timestamp: new Date("2026-01-01") }],
      });
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      const result = await service.getPicks("league-1", "tournament-1", "draft-1", undefined);

      expect(result[0].picks.map((pick) => pick.pokemon.id)).toEqual(["pikachu"]);
    });

  });

  describe("getOrder", () => {
    it("uses getDraftOrder's (seeded) order rather than draft.teams' raw order", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [teamA, teamB],
        useRandomSeeding: true,
        counter: 0,
      });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetDraftOrder.mockReturnValue([teamB, teamA]);

      const result = await service.getOrder("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(mockedGetDraftOrder).toHaveBeenCalledWith(draft);
      expect(result[0].map((p: any) => p.teamName)).toEqual(["B", "A"]);
    });

    it("reverses even-indexed (1-based odd) rounds for snake progression", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [teamA, teamB], orderProgression: "snake" });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetDraftOrder.mockReturnValue([teamA, teamB]);

      const result = await service.getOrder("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(result[0].map((p: any) => p.teamName)).toEqual(["A", "B"]);
      expect(result[1].map((p: any) => p.teamName)).toEqual(["B", "A"]);
    });

    it("includes each team's already-made pick by round", async () => {
      const teamA = buildTeam({
        teamName: "A",
        pickLog: [{ pokemon: { id: "pikachu" } }],
      });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [teamA] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetDraftOrder.mockReturnValue([teamA]);

      const result = await service.getOrder("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(result[0][0].pokemon).toEqual({ id: "pikachu", name: "Pikachu" });
      expect(result[1][0].pokemon).toBeUndefined();
    });

    it("names slots Team 1, Team 2 until a random order is drawn", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const draft = buildDraft({
        teams: [teamA, teamB],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
        orderDrawnAt: null,
      });
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetDraftOrder.mockReturnValue([teamA, teamB]);

      const result = await service.getOrder("league-1", "tournament-1", "draft-1", undefined);

      expect(result[0].map((p: any) => p.teamName)).toEqual(["Team 1", "Team 2"]);
      expect(result[1].map((p: any) => p.teamName)).toEqual(["Team 2", "Team 1"]);
    });
  });

  describe("drawOrder", () => {
    it("refuses before the roster is locked", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament({ phase: "signups" }));
      draftRepo.findDraft.mockResolvedValue(buildDraft({ status: "PRE_DRAFT", name: "Pool A" }));
      draftEngine.drawOrder = jest.fn();

      await expect(
        service.drawOrder("league-1", "tournament-1", "draft-1", "auth0|owner"),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
      expect(draftEngine.drawOrder).not.toHaveBeenCalled();
    });

    it("refuses anyone who can't run drafts", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament({ phase: "roster-locked" }));
      draftRepo.findDraft.mockResolvedValue(buildDraft({ status: "PRE_DRAFT", name: "Pool A" }));
      draftEngine.drawOrder = jest.fn();

      await expect(
        service.drawOrder("league-1", "tournament-1", "draft-1", "auth0|stranger"),
      ).rejects.toThrow();
      expect(draftEngine.drawOrder).not.toHaveBeenCalled();
    });

    it("draws as the organizer once the roster is locked", async () => {
      const tournament = buildTournament({ phase: "roster-locked" });
      const draft = buildDraft({ status: "PRE_DRAFT", name: "Pool A" });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftEngine.drawOrder = jest.fn().mockResolvedValue(undefined);
      mockedGetDraftDetails.mockResolvedValue({});

      await service.drawOrder("league-1", "tournament-1", "draft-1", "auth0|owner");

      expect(draftEngine.drawOrder).toHaveBeenCalledWith(
        tournament,
        draft,
        "organizer",
        "auth0|owner",
      );
    });
  });

  describe("blind drafts", () => {
    function blindSetup(status = "IN_PROGRESS") {
      const own = buildTeam({
        teamName: "Own",
        coach: { name: "Ash", auth0Id: "auth0|coach-1", timezone: "UTC" },
        pickLog: [{ pokemon: { id: "pikachu" }, timestamp: new Date() }],
      });
      const rival = buildTeam({
        teamName: "Rival",
        coach: { name: "Gary", auth0Id: "auth0|coach-2", timezone: "UTC" },
        pickLog: [{ pokemon: { id: "pikachu" }, timestamp: new Date() }],
      });
      const draft = buildDraft({
        teams: [own, rival],
        picksVisibleTo: "ownTeam",
        status,
      });
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetDraftOrder.mockReturnValue([own, rival]);
      return { own, rival };
    }

    it("getPicks hides other teams' picks but reports their count", async () => {
      blindSetup();

      const result = await service.getPicks("league-1", "tournament-1", "draft-1", "auth0|coach-1");

      expect(result[0].picksHidden).toBe(false);
      expect(result[0].picks).toHaveLength(1);
      expect(result[1]).toMatchObject({ picksHidden: true, picks: [], pickCount: 1 });
    });

    it("getPicks shows every team to staff", async () => {
      blindSetup();

      const result = await service.getPicks("league-1", "tournament-1", "draft-1", "auth0|owner");

      expect(result.map((team) => team.picksHidden)).toEqual([false, false]);
    });

    it("getPicks reveals everything once the draft is completed", async () => {
      blindSetup("COMPLETED");

      const result = await service.getPicks("league-1", "tournament-1", "draft-1", "auth0|coach-1");

      expect(result.map((team) => team.picksHidden)).toEqual([false, false]);
    });

    it("getOrder marks other teams' slots hidden instead of naming the Pokemon", async () => {
      blindSetup();

      const result = await service.getOrder("league-1", "tournament-1", "draft-1", "auth0|coach-1");

      expect(result[0][0]).toMatchObject({ teamName: "Own", pokemon: { id: "pikachu" } });
      expect(result[0][1]).toMatchObject({ teamName: "Rival", hidden: true });
      expect(result[0][1].pokemon).toBeUndefined();
    });

    it("getPowerRankings leaves out teams the viewer cannot see", async () => {
      blindSetup();
      mockedGetLatestRoster.mockReturnValue([]);

      const result = (await service.getPowerRankings(
        "league-1",
        "tournament-1",
        "draft-1",
        "auth0|coach-1",
      )) as { info: { name: string; index: number } }[];

      expect(result.map((team) => team.info)).toEqual([
        expect.objectContaining({ name: "Own", index: 0 }),
      ]);
    });

    it("getTeams empties hidden rosters", async () => {
      blindSetup();
      stageRepo.findAllByTournament.mockResolvedValue([]);
      mockedGetLatestRoster.mockReturnValue([{ id: "pikachu", addons: undefined }]);

      const result = await service.getTeams("league-1", "tournament-1", "draft-1", "auth0|coach-1");

      expect(result.teams.map((team: any) => [team.picksHidden, team.draft.length])).toEqual([
        [false, 1],
        [true, 0],
      ]);
    });
  });

  describe("draftPick", () => {
    it("throws FORBIDDEN when the caller is neither an organizer nor the team's coach", async () => {
      const tournament = buildTournament({ owner: "auth0|owner", staff: [] });
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(false);
      const dto = { add: [{ pokemonId: "pikachu" }] } as DraftDto;

      await expect(
        service.draftPick("league-1", "tournament-1", "draft-1", "team-1", "auth0|stranger", dto),
      ).rejects.toMatchObject({ code: "AUTH-002" });
      expect(draftEngine.batchDraftPokemon).not.toHaveBeenCalled();
    });

    it("allows the team's own coach to draft", async () => {
      const tournament = buildTournament();
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(true);
      const dto = { add: [{ pokemonId: "pikachu" }] } as DraftDto;
      const details = { leagueName: "Test League" };
      mockedGetDraftDetails.mockResolvedValue(details);

      const result = await service.draftPick(
        "league-1", "tournament-1", "draft-1", "team-1", "auth0|coach-1", dto,
      );

      expect(draftEngine.batchDraftPokemon).toHaveBeenCalledWith(
        tournament, draft, team, dto, false, "auth0|coach-1",
      );
      expect(result).toBe(details);
    });

    it("allows a tournament organizer to draft on behalf of a team they don't coach", async () => {
      const tournament = buildTournament({ owner: "auth0|owner-2" });
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(false);
      const dto = { add: [{ pokemonId: "pikachu" }] } as DraftDto;
      mockedGetDraftDetails.mockResolvedValue({});

      await service.draftPick(
        "league-1", "tournament-1", "draft-1", "team-1", "auth0|owner-2", dto,
      );

      expect(draftEngine.batchDraftPokemon).toHaveBeenCalledWith(
        tournament, draft, team, dto, true, "auth0|owner-2",
      );
    });
  });

  describe("setPicks", () => {
    it("throws FORBIDDEN for a non-coach, non-organizer caller", async () => {
      const tournament = buildTournament();
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(false);

      await expect(
        service.setPicks(
          "league-1", "tournament-1", "draft-1", "team-1", "auth0|stranger",
          { picks: [] } as SetPicksDto,
        ),
      ).rejects.toMatchObject({ code: "AUTH-002" });
      expect(teamRepo.updatePicks).not.toHaveBeenCalled();
    });

    it("sets and saves the team's queued picks for the coach", async () => {
      const tournament = buildTournament();
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(true);
      const dto = { picks: [[{ pokemonId: "pikachu" }]] } as SetPicksDto;

      const result = await service.setPicks(
        "league-1", "tournament-1", "draft-1", "team-1", "auth0|coach-1", dto,
      );

      expect(teamRepo.updatePicks).toHaveBeenCalledWith(team._id, dto.picks);
      expect(result).toEqual({ message: "Draft pick set successfully." });
    });

    it("checks whether the newly-saved queue can be auto-drafted right away", async () => {
      const tournament = buildTournament();
      const team = buildTeam();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      draftRepo.findTeamInDraftOrThrow.mockResolvedValue(team);
      mockedIsCoach.mockResolvedValue(true);
      const dto = { picks: [[{ pokemonId: "pikachu" }]] } as SetPicksDto;

      await service.setPicks(
        "league-1", "tournament-1", "draft-1", "team-1", "auth0|coach-1", dto,
      );

      expect(team.picks).toEqual(dto.picks);
      expect(draftEngine.autoDraftFromQueueIfOnClock).toHaveBeenCalledWith(
        tournament, draft, team,
      );
    });
  });

  describe("setState", () => {
    it("throws FORBIDDEN for a non-organizer", async () => {
      const tournament = buildTournament({ owner: "auth0|owner", staff: [] });
      const draft = buildDraft();
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      await expect(
        service.setState("league-1", "tournament-1", "draft-1", "auth0|stranger", {
          state: "play",
        }),
      ).rejects.toMatchObject({ code: "AUTH-002" });
      expect(draftEngine.setDraftState).not.toHaveBeenCalled();
    });

    it("delegates to the draft engine for an organizer", async () => {
      const tournament = buildTournament({ owner: "auth0|owner" });
      const draft = buildDraft();
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      const result = await service.setState(
        "league-1", "tournament-1", "draft-1", "auth0|owner", { state: "play" },
      );

      expect(draftEngine.setDraftState).toHaveBeenCalledWith(
        tournament,
        draft,
        "play",
        "auth0|owner",
      );
      expect(result).toEqual({ message: "Timer set successfully." });
      expect(logWriter.record).not.toHaveBeenCalled();
    });

    it("logs who was left short when an organizer finishes the draft", async () => {
      const tournament = buildTournament({ owner: "auth0|owner" });
      const draft = buildDraft({ name: "Pool A", slug: "pool-a", status: "IN_PROGRESS" });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedOwedPicks.mockReturnValueOnce([{ team: { teamName: "Team Rocket" }, count: 2 }]);
      draftEngine.setDraftState.mockImplementation(async (_t, d) => {
        (d as any).status = "COMPLETED";
      });

      await service.setState("league-1", "tournament-1", "draft-1", "auth0|owner", {
        state: "finish",
      });

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|owner",
        expect.objectContaining({
          type: "pool.changed",
          summary: "Finished the draft in Pool A with picks still owed by Team Rocket (2)",
        }),
      );
    });
  });

  describe("updateSettings", () => {
    it("refuses a channel outside the tournament's Discord server and saves nothing", async () => {
      const tournament = buildTournament({
        owner: "auth0|owner",
        discordSettings: { guildId: "111111111111111111" },
      });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(buildDraft());
      (draftEngine as any).updateSettings = jest.fn();
      discordService.findTargetProblems.mockResolvedValue([
        "Channel 222222222222222222 is not in that Discord server.",
      ]);

      await expect(
        service.updateSettings("league-1", "tournament-1", "draft-1", "auth0|owner", {
          channelId: "222222222222222222",
        }),
      ).rejects.toMatchObject({ code: "TRN-003" });

      expect(discordService.findTargetProblems).toHaveBeenCalledWith({
        guildId: "111111111111111111",
        channelIds: ["222222222222222222"],
      });
      expect((draftEngine as any).updateSettings).not.toHaveBeenCalled();
    });
  });

  describe("skipPick", () => {
    it("throws FORBIDDEN for a non-organizer", async () => {
      const tournament = buildTournament({ owner: "auth0|owner", staff: [] });
      const draft = buildDraft();
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      await expect(
        service.skipPick("league-1", "tournament-1", "draft-1", "auth0|stranger"),
      ).rejects.toMatchObject({ code: "AUTH-002" });
      expect(draftEngine.skipCurrentPick).not.toHaveBeenCalled();
    });

    it("delegates to the draft engine for an organizer", async () => {
      const tournament = buildTournament({ owner: "auth0|owner" });
      const draft = buildDraft();
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);

      draftEngine.skipCurrentPick.mockResolvedValue("skipped");

      const result = await service.skipPick("league-1", "tournament-1", "draft-1", "auth0|owner");

      expect(draftEngine.skipCurrentPick).toHaveBeenCalledWith(
        tournament,
        draft,
        "organizer",
      );
      expect(result).toEqual({ message: "Skip successful." });
    });

    it("logs whose pick the organizer skipped", async () => {
      const tournament = buildTournament({ owner: "auth0|owner" });
      const draft = buildDraft({ name: "Pool A", slug: "pool-a", sequentialTurns: true });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      mockedGetCurrentPickingTeam.mockReturnValueOnce({ teamName: "Team Rocket" });
      draftEngine.skipCurrentPick.mockResolvedValue("skipped");

      await service.skipPick("league-1", "tournament-1", "draft-1", "auth0|owner");

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|owner",
        expect.objectContaining({ summary: "Skipped Team Rocket's pick in Pool A" }),
      );
    });

    it.each([
      ["stale", "DR-"],
      ["busy", "DR-013"],
    ] as const)("does not report success when the skip was %s", async (outcome, code) => {
      draftRepo.findTournament.mockResolvedValue(buildTournament({ owner: "auth0|owner" }));
      draftRepo.findDraft.mockResolvedValue(buildDraft());
      draftEngine.skipCurrentPick.mockResolvedValue(outcome);

      await expect(
        service.skipPick("league-1", "tournament-1", "draft-1", "auth0|owner"),
      ).rejects.toMatchObject({ code: expect.stringContaining(code) });
    });
  });

  describe("createPool", () => {
    it("refuses a non-organizer", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());

      await expect(
        service.createPool("league-1", "tournament-1", "auth0|nobody", {
          name: "Alpha",
        }),
      ).rejects.toThrow();
      expect(draftRepo.create).not.toHaveBeenCalled();
    });

    it("refuses a name another pool already uses", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findAllByTournament.mockResolvedValue([
        buildDraft({ name: "Alpha" }),
      ]);

      await expect(
        service.createPool("league-1", "tournament-1", "auth0|owner", {
          name: "  Alpha  ",
        }),
      ).rejects.toThrow();
      expect(draftRepo.create).not.toHaveBeenCalled();
    });

    it("refuses a window that closes before it opens", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());

      await expect(
        service.createPool("league-1", "tournament-1", "auth0|owner", {
          name: "Alpha",
          draftStart: "2026-10-10T18:00:00.000Z",
          draftEnd: "2026-10-09T18:00:00.000Z",
        }),
      ).rejects.toThrow();
      expect(draftRepo.create).not.toHaveBeenCalled();
    });

    it("creates the pool with a trimmed name", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.create.mockResolvedValue(
        buildDraft({ slug: "alpha", name: "Alpha" }),
      );

      const result = await service.createPool(
        "league-1",
        "tournament-1",
        "auth0|owner",
        { name: "  Alpha  " },
      );

      expect(draftRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Alpha", tournamentId: "tournament-1" }),
      );
      expect(result).toEqual({ poolSlug: "alpha", name: "Alpha" });
    });
  });

  describe("a new pool's rules", () => {
    it("starts from the shared rules and keeps them on the tournament", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findAllByTournament.mockResolvedValue([
        buildDraft({ name: "Alpha", timerLength: 7200, allowRemovals: true }),
      ]);
      draftRepo.create.mockResolvedValue(
        buildDraft({ slug: "beta", name: "Beta" }),
      );

      await service.createPool("league-1", "tournament-1", "auth0|owner", {
        name: "Beta",
      });

      const rules = expect.objectContaining({
        timerLength: 7200,
        allowRemovals: true,
      });
      expect(draftRepo.savePoolRules).toHaveBeenCalledWith("tournament-1", rules);
      expect(draftRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Beta", rules }),
      );
    });
  });

  describe("updatePoolRules", () => {
    const pool = (slug: string, overrides: Record<string, unknown> = {}) =>
      buildDraft({
        slug,
        name: slug,
        status: "PRE_DRAFT",
        timerLength: 3600,
        noTimer: false,
        save: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      });
    const save = (dto: UpdatePoolRulesDto, sub = "auth0|owner") =>
      service.updatePoolRules("league-1", "tournament-1", sub, dto);

    beforeEach(() => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      Object.assign(draftEngine, {
        applySettings: jest.fn(
          DraftEngineService.prototype.applySettings.bind(draftEngine),
        ),
        afterSettings: jest.fn().mockResolvedValue(undefined),
        setNoTimer: jest.fn().mockResolvedValue(undefined),
      });
    });

    it("refuses anyone who can't run drafts", async () => {
      await expect(save({}, "auth0|nobody")).rejects.toThrow();
      expect(draftRepo.savePoolRules).not.toHaveBeenCalled();
    });

    it("refuses once the tournament is completed", async () => {
      draftRepo.findTournament.mockResolvedValue(
        buildTournament({ completed: true }),
      );
      await expect(
        save({ shared: { allowRemovals: true } }),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COMPLETED.code });
    });

    it("gives a shared change to the pools that follow it, in one log entry", async () => {
      const pools = [pool("a"), pool("b", { timerLength: 600 }), pool("c")];
      draftRepo.findAllByTournament.mockResolvedValue(pools);

      await save({ shared: { timerLength: 7200 }, reason: "Slower" });

      expect(pools.map(({ timerLength }) => timerLength)).toEqual([
        7200, 600, 7200,
      ]);
      expect(logWriter.record).toHaveBeenCalledTimes(1);
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|owner",
        expect.objectContaining({
          summary: "Changed pick timer length for every pool",
          reason: "Slower",
        }),
      );
    });

    it("names the pool when only that pool changes", async () => {
      const pools = [pool("a"), pool("b")];
      draftRepo.findAllByTournament.mockResolvedValue(pools);

      await save({
        pools: [{ poolSlug: "b", rules: { orderProgression: "linear" } }],
      });

      expect(pools.map(({ orderProgression }) => orderProgression)).toEqual([
        "snake",
        "linear",
      ]);
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|owner",
        expect.objectContaining({ summary: "Changed pick order in b" }),
      );
    });

    it("saves nothing when one pool's dates don't work", async () => {
      const pools = [
        pool("a"),
        pool("b", { draftStart: new Date("2027-02-01T00:00:00Z") }),
        pool("c"),
      ];
      draftRepo.findAllByTournament.mockResolvedValue(pools);

      await expect(
        save({ shared: { draftEnd: "2027-01-10T00:00:00.000Z" } }),
      ).rejects.toThrow("b: This pool closes before it opens.");
      expect(draftRepo.savePoolRules).not.toHaveBeenCalled();
      for (const { save: saved } of pools) expect(saved).not.toHaveBeenCalled();
    });

    it("keeps the tournament's dates at the widest pool window", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([pool("a"), pool("b")]);

      await save({
        shared: { draftStart: "2027-01-10T00:00:00.000Z" },
        pools: [
          {
            poolSlug: "b",
            rules: { draftStart: "2027-01-05T00:00:00.000Z" },
          },
        ],
      });

      expect(draftRepo.savePoolRules).toHaveBeenCalledWith(
        "tournament-1",
        expect.anything(),
        { draftStart: new Date("2027-01-05T00:00:00.000Z"), draftEnd: null },
      );
    });

    it("restarts the clock only in a pool that is drafting", async () => {
      const pools = [pool("a"), pool("b", { status: "IN_PROGRESS" })];
      draftRepo.findAllByTournament.mockResolvedValue(pools);

      await save({ shared: { noTimer: true } });

      expect(pools[0].noTimer).toBe(true);
      expect(draftEngine.setNoTimer).toHaveBeenCalledTimes(1);
      expect(draftEngine.setNoTimer).toHaveBeenCalledWith(
        expect.anything(),
        pools[1],
        true,
      );
    });

    it("refuses a turn order change once every pool has started", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([
        pool("a", { status: "IN_PROGRESS" }),
      ]);
      await expect(
        save({ shared: { orderProgression: "linear" } }),
      ).rejects.toThrow("before the draft starts");
    });

    it("refuses a channel outside the linked server", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([pool("a")]);
      discordService.findTargetProblems.mockResolvedValue(["Not in the server."]);
      await expect(
        save({ shared: { channelId: "123456789012345678" } }),
      ).rejects.toThrow("Not in the server.");
      expect(draftRepo.savePoolRules).not.toHaveBeenCalled();
    });
  });

  describe("deletePool", () => {
    it("refuses once the draft has started", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(
        buildDraft({ status: "IN_PROGRESS", teams: [] }),
      );

      await expect(
        service.deletePool("league-1", "tournament-1", "draft-1", "auth0|owner"),
      ).rejects.toThrow();
      expect(draftRepo.delete).not.toHaveBeenCalled();
    });

    it("refuses when a team already has picks", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(
        buildDraft({
          status: "PRE_DRAFT",
          teams: [buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] })],
        }),
      );

      await expect(
        service.deletePool("league-1", "tournament-1", "draft-1", "auth0|owner"),
      ).rejects.toThrow();
      expect(draftRepo.delete).not.toHaveBeenCalled();
    });

    it("unassigns its teams rather than deleting them", async () => {
      const team = buildTeam();
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(
        buildDraft({ status: "PRE_DRAFT", teams: [team], _id: "draft-oid" }),
      );

      const result = await service.deletePool(
        "league-1",
        "tournament-1",
        "draft-1",
        "auth0|owner",
      );

      expect(draftEngine.cancelScheduledJobs).toHaveBeenCalled();
      expect(teamRepo.update).toHaveBeenCalledWith(team._id, { draftId: null });
      expect(draftRepo.delete).toHaveBeenCalledWith("draft-oid");
      expect(result).toEqual({ message: "Draft pool deleted.", unassigned: 1 });
    });

    it("unassigns and deletes only inside the transaction", async () => {
      draftRepo.findTournament.mockResolvedValue(buildTournament());
      draftRepo.findDraft.mockResolvedValue(
        buildDraft({ status: "PRE_DRAFT", teams: [buildTeam()] }),
      );
      transactions.run.mockResolvedValueOnce(undefined);

      await service.deletePool(
        "league-1",
        "tournament-1",
        "draft-1",
        "auth0|owner",
      );

      expect(transactions.run).toHaveBeenCalledTimes(1);
      expect(teamRepo.update).not.toHaveBeenCalled();
      expect(draftRepo.delete).not.toHaveBeenCalled();
    });
  });

  describe("getTeams", () => {
    it("returns roster-only teams (no record) when the tournament has no stages", async () => {
      const team = buildTeam({
        teamName: "A",
        coach: { name: "Ash", auth0Id: "auth0|coach-1", timezone: "UTC" },
      });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [team] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      stageRepo.findAllByTournament.mockResolvedValue([]);
      mockedGetDraftOrder.mockReturnValue([team]);
      mockedGetLatestRoster.mockReturnValue([{ id: "pikachu", addons: undefined }]);

      const result = await service.getTeams("league-1", "tournament-1", "draft-1", "auth0|coach-1");

      expect(result.teams).toEqual([
        {
          id: team._id.toString(),
          coach: "Ash",
          logo: undefined,
          draft: [
            {
              id: "pikachu",
              name: "Pikachu",
              capt: { tera: undefined },
              cost: 10,
              draftFormes: undefined,
            },
          ],
          name: "A",
          isCoach: true,
          timezone: "UTC",
          picksHidden: false,
        },
      ]);
    });

    it("excludes dropped teams from the public listing", async () => {
      const approved = buildTeam({ teamName: "Approved" });
      const dropped = buildTeam({ teamName: "Dropped", status: "dropped" });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [approved, dropped] });
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      stageRepo.findAllByTournament.mockResolvedValue([]);
      mockedGetDraftOrder.mockReturnValue([approved, dropped]);
      mockedGetLatestRoster.mockReturnValue([]);

      const result = await service.getTeams("league-1", "tournament-1", "draft-1", "auth0|sub");

      expect(result.teams.map((t: any) => t.name)).toEqual(["Approved"]);
    });

    it("reads against a tournament with several stages without being told which", async () => {
      const team = buildTeam({ teamName: "A" });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [team] });
      const stages = [
        { _id: new Types.ObjectId(), rounds: [], pools: [], entrants: [] },
        { _id: new Types.ObjectId(), rounds: [], pools: [], entrants: [] },
      ] as any[];
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      stageRepo.findAllByTournament.mockResolvedValue(stages);
      teamRepo.findManyByIds.mockResolvedValue([team]);
      matchupRepo.findByStages.mockResolvedValue([]);
      mockedCalculateDivisionPokemonStandings.mockResolvedValue([]);
      mockedCalculateDivisionTeamStandings.mockResolvedValue({
        teamStandings: [],
        diffMode: "pokemon",
      });
      mockedGetDraftOrder.mockReturnValue([team]);
      mockedGetLatestRoster.mockReturnValue([]);

      await expect(
        service.getTeams("league-1", "tournament-1", "draft-1", "auth0|sub"),
      ).resolves.toBeDefined();

      expect(matchupRepo.findByStages).toHaveBeenCalledWith(
        stages.map((s) => s._id),
      );
    });

    it("merges win/loss record and diffMode when exactly one stage is resolved", async () => {
      const team = buildTeam({ teamName: "A" });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [team] });
      const stage = { _id: new Types.ObjectId(), rounds: [] } as any;
      draftRepo.findTournament.mockResolvedValue(tournament);
      draftRepo.findDraft.mockResolvedValue(draft);
      stageRepo.findBySlug.mockResolvedValue(stage);
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      teamRepo.findManyByIds.mockResolvedValue([team]);
      matchupRepo.findByStages.mockResolvedValue([]);
      mockedCalculateDivisionPokemonStandings.mockResolvedValue([]);
      mockedCalculateDivisionTeamStandings.mockResolvedValue({
        teamStandings: [
          { id: team._id.toString(), wins: 3, losses: 1, pokemonDiff: 2, gameDiff: 1 },
        ],
        diffMode: "pokemon",
      });
      mockedGetDraftOrder.mockReturnValue([team]);
      mockedGetLatestRoster.mockReturnValue([]);

      const result = await service.getTeams("league-1", "tournament-1", "draft-1", "auth0|sub", "stage-1");

      expect(stageRepo.findBySlug).toHaveBeenCalledWith(
        draft.tournamentId,
        "stage-1",
      );
      expect((result.teams[0] as any).record).toEqual({ wins: 3, losses: 1, pokemonDiff: 2, gameDiff: 1 });
      expect((result.teams[0] as any).diffMode).toBe("pokemon");
    });
  });
});
