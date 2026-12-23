import { EventEmitter2 } from "@nestjs/event-emitter";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { TransactionRunner } from "@core/database/transaction-runner";
import { ErrorCodes } from "@core/pdz-error-codes";
import mongoose, { Types } from "mongoose";
import { DraftRepository } from "../draft/draft.repository";
import { TeamRepository } from "../team/team.repository";
import { LeagueMatchupRepository } from "../matchup/sub-modules/league-matchup/league-matchup.repository";
import { HostedTournamentRepository } from "../tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TierListRepository } from "../tier-list/tier-list.repository";
import { UserService } from "../user/user.service";
import { BracketAdvancementService } from "./bracket-advancement.service";
import { getRosterByRound } from "./domain/roster";
import { StageRepository } from "./stage.repository";
import { StageService } from "./stage.service";

jest.mock("./domain/roster", () => ({
  getRosterByRound: jest.fn(),
}));

const mockedGetRosterByRound = getRosterByRound as jest.Mock;

function buildTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tournament-1",
    owner: "auth0|owner",
    staff: [],
    phase: "matches",
    forfeit: { gameDiff: 3 },
    diffMode: "pokemon",
    ...overrides,
  } as any;
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    logo: "logo-key",
    coach: { _id: new Types.ObjectId(), name: "Giovanni" },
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

function buildStage(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    tournamentId: new Types.ObjectId(),
    type: "round-robin",
    rounds: [],
    pools: [],
    trades: [],
    seedingLog: [],
    currentRoundIndex: 0,
    ...overrides,
  } as any;
}

describe("StageService", () => {
  const emit = jest.fn();
  let stageRepo: jest.Mocked<StageRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let hostedTournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let advancement: jest.Mocked<BracketAdvancementService>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let service: StageService;
  let transactionLog: string[];
  let logWriter: { record: jest.Mock };

  beforeEach(() => {
    emit.mockReset();
    logWriter = { record: jest.fn().mockResolvedValue(undefined) };
    transactionLog = [];
    teamRepo = {
      isCoachSeatedInTournament: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<TeamRepository>;
    stageRepo = {
      findAllByTournament: jest.fn(),
      findByIdOrNull: jest.fn(async () => buildStage()),
    } as unknown as jest.Mocked<StageRepository>;
    matchupRepo = {
      findBySlug: jest.fn(),
      findBySlugPopulated: jest.fn(),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;
    hostedTournamentRepo = {
      findBySlug: jest.fn(),
      findById: jest.fn().mockResolvedValue(null),
      markFirstResult: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    tierListRepo = {
      findForTournament: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<TierListRepository>;
    advancement = {
      applyToTournament: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<BracketAdvancementService>;
    draftRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      findPoolsOfTeams: jest.fn().mockResolvedValue([]),
      markPlaying: jest.fn(async () => {
        transactionLog.push("markPlaying");
      }),
    } as unknown as jest.Mocked<DraftRepository>;
    service = new StageService(
      stageRepo,
      matchupRepo,
      hostedTournamentRepo,
      tierListRepo,
      advancement,
      draftRepo,
      {
        run: async (work: () => Promise<unknown>) => {
          transactionLog.push("begin");
          const result = await work();
          transactionLog.push("commit");
          return result;
        },
      } as unknown as TransactionRunner,
      teamRepo,
      {
        displayNamesFor: jest.fn(
          async (ids: string[]) =>
            new Map(ids.map((id) => [id, `Name of ${id}`])),
        ),
      } as unknown as UserService,
      logWriter as unknown as TournamentLogWriter,
      { emit } as unknown as EventEmitter2,
    );

    mockedGetRosterByRound.mockReturnValue([]);
  });

  describe("listStages", () => {
    it("maps each stage to a lightweight summary", async () => {
      const tournament = buildTournament();
      hostedTournamentRepo.findBySlug.mockResolvedValue(tournament);
      const stage = buildStage({
        name: "Regular Season",
        type: "round-robin",
        order: 1,
      });
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      const result = await service.listStages("league-1", "tournament-1");

      expect(result).toEqual([
        {
          _id: stage._id.toString(),
          name: "Regular Season",
          type: "round-robin",
          order: 1,
          public: true,
        },
      ]);
    });

    it("hides a non-public stage from anyone but an organizer", async () => {
      const tournament = buildTournament({ owner: "auth0|owner" });
      hostedTournamentRepo.findBySlug.mockResolvedValue(tournament);
      const visible = buildStage({ name: "Regular Season" });
      const hidden = buildStage({ name: "Playoffs" });
      (hidden as any).public = false;
      stageRepo.findAllByTournament.mockResolvedValue([visible, hidden]);

      const anonymous = await service.listStages("league-1", "tournament-1");
      expect(anonymous.map((stage) => stage.name)).toEqual(["Regular Season"]);

      const stranger = await service.listStages(
        "league-1",
        "tournament-1",
        "auth0|stranger",
      );
      expect(stranger.map((stage) => stage.name)).toEqual(["Regular Season"]);

      const organizer = await service.listStages(
        "league-1",
        "tournament-1",
        "auth0|owner",
      );
      expect(organizer.map((stage) => stage.name)).toEqual([
        "Regular Season",
        "Playoffs",
      ]);
      expect(organizer[1].public).toBe(false);
    });
  });

  describe("match reports", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();

    function setup(overrides: Record<string, unknown> = {}) {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: {
          score: 0,
          team: buildTeam({
            coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" },
          }),
        },
        side2: {
          score: 0,
          team: buildTeam({
            coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-2" },
          }),
        },
        save: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      } as any;
      matchupRepo.findBySlugPopulated.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      mockedGetRosterByRound.mockImplementation((team) =>
        team === matchup.side1.team
          ? [{ id: "pikachu" }, { id: "raichu" }]
          : [{ id: "mewtwo" }, { id: "mew" }],
      );
      return matchup;
    }

    function game(
      side1: Record<string, unknown>,
      side2: Record<string, unknown>,
    ) {
      return {
        winner: "side1",
        team1: { score: 2, pokemon: new Map(Object.entries(side1)) },
        team2: { score: 0, pokemon: new Map(Object.entries(side2)) },
      };
    }

    const twoNil = {
      matches: [
        game(
          { pikachu: { status: "survived" } },
          { mewtwo: { status: "fainted" } },
        ),
      ],
    } as any;

    function storedReport(overrides: Record<string, unknown> = {}) {
      return {
        submittedBy: "auth0|coach-2",
        submittedAt: new Date(),
        results: [],
        side1Score: 0,
        side2Score: 2,
        winner: "side2",
        ...overrides,
      };
    }

    function reportedByOpponent(
      matchSettings: Record<string, unknown> = {},
      reportOverrides: Record<string, unknown> = {},
    ) {
      const matchup = setup({ status: "pending" });
      matchup.report = storedReport({
        team: matchup.side2.team._id,
        ...reportOverrides,
      });
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString(), matchSettings }),
      );
      return matchup;
    }

    const review = (sub: string, approve: boolean, seen = {}) =>
      service.reviewMatchupReport(
        "league-1",
        "tournament-1",
        "match-1",
        sub,
        approve,
        seen,
      );

    const dispute = (sub: string, submittedAt: Date) =>
      service.disputeMatchupReport("league-1", "tournament-1", "match-1", sub, {
        submittedAt: submittedAt.toISOString(),
        reason: "Wrong score",
      });

    it("lets the opponent approve only when the tournament allows it", async () => {
      const refused = reportedByOpponent();
      await expect(review("auth0|coach-1", true)).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.CANNOT_APPROVE.code,
      });
      expect(refused.save).not.toHaveBeenCalled();

      const matchup = reportedByOpponent({ opponentApproval: true });
      await expect(review("auth0|coach-1", true)).resolves.toMatchObject({
        status: "approved",
      });
      expect(matchup).toMatchObject({ winner: "side2", status: "approved" });
      expect(advancement.applyToTournament).toHaveBeenCalled();
    });

    it("never lets a coach approve their own report, or reject any", async () => {
      reportedByOpponent({ opponentApproval: true });
      await expect(review("auth0|coach-2", true)).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.CANNOT_APPROVE.code,
      });
      await expect(review("auth0|coach-1", false)).rejects.toMatchObject({
        code: ErrorCodes.AUTH.FORBIDDEN.code,
      });
      await expect(review("auth0|stranger", true)).rejects.toMatchObject({
        code: ErrorCodes.AUTH.FORBIDDEN.code,
      });
    });

    it("lets only the opponent dispute, whatever the setting", async () => {
      const matchup = reportedByOpponent();
      const { submittedAt } = matchup.report;
      await expect(dispute("auth0|coach-2", submittedAt)).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.NOT_PARTICIPANT.code,
      });
      await dispute("auth0|coach-1", submittedAt);
      expect(matchup.report.dispute).toMatchObject({ reason: "Wrong score" });
      expect(matchup.status).toBe("pending");
      await expect(dispute("auth0|coach-1", submittedAt)).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.ALREADY_DISPUTED.code,
      });
    });

    it("stops an organizer approving a report disputed since they opened it", async () => {
      const matchup = reportedByOpponent(
        {},
        { dispute: { at: new Date(), reason: "No" } },
      );
      await expect(
        review("auth0|owner", true, { disputed: false }),
      ).rejects.toMatchObject({ code: ErrorCodes.MATCHUP.REPORT_CHANGED.code });
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("keeps a dispute when the reporter resubmits, and stops the opponent overwriting", async () => {
      const matchup = reportedByOpponent(
        {},
        { dispute: { at: new Date(), reason: "No" } },
      );
      const submit = (sub: string) =>
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          "match-1",
          sub,
          twoNil,
        );
      await expect(submit("auth0|coach-1")).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.OPPONENT_REPORTED.code,
      });
      await submit("auth0|coach-2");
      expect(matchup.report).toMatchObject({
        winner: "side1",
        dispute: { reason: "No" },
      });
    });

    it("requires replays of coaches but not of organizers or forfeits", async () => {
      const settings = { requireReplays: true };
      const submit = (sub: string, dto: object) =>
        service.submitMatchupReport("league-1", "tournament-1", "match-1", sub, {
          ...twoNil,
          ...dto,
        } as any);
      const fresh = () => {
        setup();
        hostedTournamentRepo.findBySlug.mockResolvedValue(
          buildTournament({
            id: TOURNAMENT_ID.toString(),
            matchSettings: settings,
          }),
        );
      };

      fresh();
      await expect(submit("auth0|coach-1", {})).rejects.toMatchObject({
        code: ErrorCodes.MATCHUP.REPLAYS_REQUIRED.code,
      });
      await expect(
        submit("auth0|coach-1", {
          matches: twoNil.matches.map((match: object) => ({
            ...match,
            link: "https://replay.pokemonshowdown.com/a",
          })),
        }),
      ).resolves.toMatchObject({ status: "pending" });

      fresh();
      await expect(
        submit("auth0|coach-1", { matches: [], forfeit: true, notes: "Ill" }),
      ).resolves.toMatchObject({ status: "pending" });

      fresh();
      await expect(submit("auth0|owner", {})).resolves.toMatchObject({
        status: "approved",
      });
    });

    const lostRace = () =>
      jest
        .fn()
        .mockRejectedValue(new mongoose.Error.DocumentNotFoundError("{}"));

    it("refuses a coach's report that lands after an organizer recorded the result", async () => {
      const matchup = setup({ save: lostRace() });

      await expect(
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-1",
          twoNil,
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.MATCHUP.ALREADY_APPROVED.code });
      expect(matchup.$where).toEqual({});
    });

    it("saves an organizer's result and advances the bracket in one transaction", async () => {
      const matchup = setup();
      matchup.save.mockImplementation(async () => {
        transactionLog.push("save");
      });
      advancement.applyToTournament.mockImplementation(async () => {
        transactionLog.push("advance");
        return 0;
      });

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        twoNil,
      );

      expect(transactionLog).toEqual([
        "begin",
        "save",
        "markPlaying",
        "advance",
        "commit",
      ]);
      expect(hostedTournamentRepo.markFirstResult).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        expect.any(Date),
      );
    });

    it("refuses to approve when the organizer saw a different report", async () => {
      const matchup = setup({ report: storedReport(), status: "pending" });

      await expect(
        service.reviewMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          true,
          { submittedAt: new Date(Date.now() - 60_000).toISOString() },
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.MATCHUP.REPORT_CHANGED.code });
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("refuses a review when the coach resubmits before it saves", async () => {
      for (const approve of [true, false]) {
        const matchup = setup({
          report: storedReport(),
          status: "pending",
          save: lostRace(),
        });

        await expect(
          service.reviewMatchupReport(
            "league-1",
            "tournament-1",
            matchup.slug,
            "auth0|owner",
            approve,
          ),
        ).rejects.toMatchObject({
          code: ErrorCodes.MATCHUP.REPORT_CHANGED.code,
        });
      }
      expect(advancement.applyToTournament).not.toHaveBeenCalled();
    });

    it("refuses a result while either team's pool is still drafting", async () => {
      const matchup = setup();
      draftRepo.findPoolsOfTeams.mockResolvedValue([
        { _id: new Types.ObjectId(), name: "Pool A", status: "COMPLETED", playingAt: null },
        { _id: new Types.ObjectId(), name: "Pool B", status: "IN_PROGRESS" },
      ] as never);

      await expect(
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          twoNil,
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
        details: expect.objectContaining({ reason: "Pool B is still drafting." }),
      });
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("marks both teams' pools as playing with the report", async () => {
      const matchup = setup();
      const poolA = new Types.ObjectId();
      const poolB = new Types.ObjectId();
      draftRepo.findPoolsOfTeams.mockResolvedValue([
        { _id: poolA, name: "Pool A", status: "COMPLETED", playingAt: null },
        { _id: poolB, name: "Pool B", status: "COMPLETED", playingAt: new Date() },
      ] as never);

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        twoNil,
      );

      expect(draftRepo.markPlaying).toHaveBeenCalledWith(
        [poolA, poolB],
        matchup.report.submittedAt,
      );
      expect(transactionLog).toEqual(["begin", "markPlaying", "commit"]);
    });

    it("holds a coach's report for review", async () => {
      const matchup = setup();

      const result = await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        twoNil,
      );

      expect(result.status).toBe("pending");
      expect(matchup.status).toBe("pending");
      expect(matchup.report).toMatchObject({
        side1Score: 1,
        side2Score: 0,
        winner: "side1",
      });
      expect(hostedTournamentRepo.markFirstResult).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        matchup.report.submittedAt,
      );
    });

    it("credits the co-coach who submitted, not the primary coach", async () => {
      const primary = {
        _id: new Types.ObjectId(),
        auth0Id: "auth0|coach-1",
        name: "Primary",
      };
      const coCoach = {
        _id: new Types.ObjectId(),
        auth0Id: "auth0|co-coach",
        name: "Co-coach",
      };
      const matchup = setup();
      matchup.side1.team = buildTeam({
        primaryCoach: primary,
        coaches: [primary, coCoach],
      });

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|co-coach",
        twoNil,
      );

      expect(matchup.report).toMatchObject({ submittedBy: "auth0|co-coach" });
      expect(matchup.report).not.toHaveProperty("submittedByName");
    });

    it("stores only the known stat fields for each Pokémon", async () => {
      const matchup = setup();

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        {
          matches: [
            game(
              {
                pikachu: {
                  status: "survived",
                  kills: { direct: 2, indirect: 1, teammate: 0 },
                },
              },
              { mewtwo: { status: "fainted" } },
            ),
          ],
        } as any,
      );

      const [result] = matchup.report.results;
      expect(result.side1.pokemon.get("pikachu")).toEqual({
        status: "survived",
        kills: { direct: 2, indirect: 1, teammate: 0 },
      });
      expect(result.side2.pokemon.get("mewtwo")).toEqual({
        status: "fainted",
        kills: undefined,
      });
    });

    it.each([
      ["a coach", "auth0|coach-1"],
      ["an organizer", "auth0|owner"],
    ])(
      "refuses a result from %s crediting a Pokémon off that side's roster",
      async (_, sub) => {
        const matchup = setup();

        await expect(
          service.submitMatchupReport(
            "league-1",
            "tournament-1",
            matchup.slug,
            sub,
            {
              matches: [
                game(
                  { pikachu: { status: "survived", kills: { direct: 6 } } },
                  { mewtwo: { status: "fainted" } },
                ),
                game(
                  { mewtwo: { status: "survived", kills: { direct: 6 } } },
                  { mew: { status: "fainted" } },
                ),
              ],
            } as any,
          ),
        ).rejects.toMatchObject({
          code: "MU-006",
          details: { side: "side1", pokemon: "mewtwo" },
        });
        expect(matchup.save).not.toHaveBeenCalled();
      },
    );

    it("checks the roster at the matchup's own round", async () => {
      const matchup = setup({ round: new Types.ObjectId() });
      const tournamentRound = { _id: matchup.round, name: "Week 2" };
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          id: TOURNAMENT_ID.toString(),
          rounds: [{ _id: new Types.ObjectId(), name: "Week 1" }, tournamentRound],
          currentRoundIndex: 0,
        }),
      );

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        twoNil,
      );

      expect(mockedGetRosterByRound).toHaveBeenCalledWith(
        matchup.side1.team,
        expect.anything(),
        1,
      );
    });

    it("refuses a coach's report on a result that is already approved", async () => {
      const matchup = setup({ status: "approved", winner: "side2" });

      await expect(
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-1",
          twoNil,
        ),
      ).rejects.toMatchObject({ code: "MU-005" });
      expect(matchup.status).toBe("approved");
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("clears a stale forfeit when an organizer records a played result", async () => {
      const matchup = setup({ forfeit: true, winner: "side2" });

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        twoNil,
      );

      expect(matchup).toMatchObject({
        forfeit: false,
        winner: "side1",
        status: "approved",
      });
      expect(advancement.applyToTournament).toHaveBeenCalledWith(TOURNAMENT_ID);
    });

    it("keeps when a match was first played through later edits", async () => {
      const record = (matchup: { slug: string }) =>
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          twoNil,
        );
      const decided = new Date("2026-01-05T00:00:00Z");

      const fresh = setup();
      const before = Date.now();
      await record(fresh);
      expect(fresh.playedAt.getTime()).toBeGreaterThanOrEqual(before);

      const older = setup({ winner: "side2", updatedAt: decided });
      await record(older);
      expect(older.playedAt).toEqual(decided);

      const stamped = setup({ winner: "side2", playedAt: decided });
      await record(stamped);
      expect(stamped.playedAt).toEqual(decided);
    });

    it("announces a new result and a corrected score, not an unchanged one", async () => {
      const record = async (overrides: Record<string, unknown>) => {
        emit.mockReset();
        const matchup = setup(overrides);
        await service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          twoNil,
        );
        return emit.mock.calls.map(([, event]) => event.corrected);
      };

      expect(await record({})).toEqual([false]);
      expect(await record({ winner: "side2" })).toEqual([true]);
      const matchup = setup();
      const submit = () =>
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          twoNil,
        );
      await submit();
      emit.mockReset();
      await submit();
      expect(emit).not.toHaveBeenCalled();
    });

    it("refuses a coach's forfeit with no reason", async () => {
      const matchup = setup();

      await expect(
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-1",
          { matches: [], winner: "side1", forfeit: true, notes: "  " },
        ),
      ).rejects.toMatchObject({ code: "MU-010" });
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("lets an organizer record a forfeit without a reason", async () => {
      const matchup = setup();

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        { matches: [], winner: "side1", forfeit: true },
      );

      expect(matchup).toMatchObject({ forfeit: true, winner: "side1" });
      expect(matchup.forfeitReason).toBeUndefined();
    });

    it("keeps an organizer's forfeit reason on the result", async () => {
      const matchup = setup();

      await service.submitMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        { matches: [], winner: "side1", forfeit: true, notes: " No show " },
      );

      expect(matchup).toMatchObject({
        forfeit: true,
        forfeitReason: "No show",
        winner: "side1",
      });
    });

    it("rejecting a report on an unplayed match leaves it unplayed", async () => {
      const matchup = setup({ status: "pending", report: storedReport() });

      await service.reviewMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        false,
      );

      expect(matchup.status).toBeUndefined();
      expect(matchup.report).toBeUndefined();
    });

    it("rejecting a report restores a result that was already recorded", async () => {
      const matchup = setup({
        status: "pending",
        winner: "side1",
        report: storedReport(),
      });

      await service.reviewMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        false,
      );

      expect(matchup.status).toBe("approved");
      expect(matchup.winner).toBe("side1");
    });

    it("approving a report with no winner takes it from the reported score", async () => {
      const matchup = setup({
        status: "pending",
        winner: "side1",
        report: storedReport({ winner: undefined }),
      });

      await service.reviewMatchupReport(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        true,
      );

      expect(matchup).toMatchObject({
        winner: "side2",
        status: "approved",
        forfeit: false,
      });
    });
  });

  describe("coach Discord contact", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();

    function setup(overrides: Record<string, unknown> = {}) {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      draftRepo.findAllByTournament.mockResolvedValue([] as any);
      matchupRepo.findBySlugPopulated.mockResolvedValue({
        ...overrides,
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: {
          score: 0,
          team: buildTeam({
            coach: {
              _id: new Types.ObjectId(),
              auth0Id: "auth0|coach-1",
              discordName: "ash",
            },
          }),
        },
        side2: {
          score: 0,
          team: buildTeam({
            coach: {
              _id: new Types.ObjectId(),
              auth0Id: "auth0|coach-2",
              discordName: "gary",
            },
          }),
        },
      } as any);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      mockedGetRosterByRound.mockReturnValue([]);
    }

    const detailFor = (sub?: string) =>
      service.getMatchupDetail("league-1", "tournament-1", "match-1", sub);

    it("hides both names from a signed-out visitor", async () => {
      setup();

      const detail = await detailFor();

      expect(detail.team1).not.toHaveProperty("discordName");
      expect(detail.team2).not.toHaveProperty("discordName");
      expect(teamRepo.isCoachSeatedInTournament).not.toHaveBeenCalled();
    });

    it("shows both names to an organizer", async () => {
      setup();

      const detail = await detailFor("auth0|owner");

      expect(detail.team1.discordName).toBe("ash");
      expect(detail.team2.discordName).toBe("gary");
    });

    it("shows both names to a coach on one side", async () => {
      setup();

      const detail = await detailFor("auth0|coach-1");

      expect(detail.team1.discordName).toBe("ash");
      expect(detail.team2.discordName).toBe("gary");
    });

    it("shows both names to a coach seated elsewhere in the tournament", async () => {
      setup();
      teamRepo.isCoachSeatedInTournament.mockResolvedValue(true);

      const detail = await detailFor("auth0|coach-3");

      expect(teamRepo.isCoachSeatedInTournament).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        "auth0|coach-3",
      );
      expect(detail.team1.discordName).toBe("ash");
      expect(detail.team2.discordName).toBe("gary");
    });

    it("hides both names from a coach of another tournament", async () => {
      setup();

      const detail = await detailFor("auth0|coach-elsewhere");

      expect(detail.team1).not.toHaveProperty("discordName");
      expect(detail.team2).not.toHaveProperty("discordName");
    });

    it("names a pending report's submitter by their current display name", async () => {
      setup({
        report: {
          submittedBy: "auth0|coach-1",
          submittedAt: new Date(),
          results: [],
        },
      });

      const detail = await detailFor("auth0|coach-1");

      expect(detail.report?.submittedByName).toBe("Name of auth0|coach-1");
    });
  });

  describe("blind draft rosters", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();
    const blind = {
      _id: new Types.ObjectId(),
      picksVisibleTo: "ownTeam",
      status: "IN_PROGRESS",
    };

    function setup() {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      draftRepo.findAllByTournament.mockResolvedValue([blind] as any);
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: {
          score: 0,
          team: buildTeam({
            draftId: blind._id,
            coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" },
          }),
        },
        side2: {
          score: 0,
          team: buildTeam({
            draftId: blind._id,
            coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-2" },
          }),
        },
      } as any;
      matchupRepo.findBySlugPopulated.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      mockedGetRosterByRound.mockReturnValue([{ id: "pikachu" }]);
    }

    it("empties the opponent's roster in the matchup detail", async () => {
      setup();

      const anonymous = await service.getMatchupDetail(
        "league-1",
        "tournament-1",
        "match-1",
      );
      expect(anonymous.team1.draft).toEqual([]);
      expect(anonymous.team2.draft).toEqual([]);

      const coach = await service.getMatchupDetail(
        "league-1",
        "tournament-1",
        "match-1",
        "auth0|coach-1",
      );
      expect(coach.team1.draft).toHaveLength(1);
      expect(coach.team2.draft).toEqual([]);

      const organizer = await service.getMatchupDetail(
        "league-1",
        "tournament-1",
        "match-1",
        "auth0|owner",
      );
      expect(organizer.team1.draft).toHaveLength(1);
      expect(organizer.team2.draft).toHaveLength(1);
    });

    it("refuses the analysis unless the viewer may see both rosters", async () => {
      setup();

      for (const sub of [undefined, "auth0|coach-1"])
        await expect(
          service.getMatchupAnalysis("league-1", "tournament-1", "match-1", sub),
        ).rejects.toMatchObject({
          code: ErrorCodes.MATCHUP.ROSTERS_HIDDEN.code,
        });
    });

    it("refuses a coach's report while the opponent's roster is hidden, so it cannot probe it", async () => {
      setup();

      await expect(
        service.submitMatchupReport(
          "league-1",
          "tournament-1",
          "match-1",
          "auth0|coach-1",
          {
            matches: [
              {
                winner: "side1",
                team1: { pikachu: { kills: 1, brought: 1 } },
                team2: { mewtwo: { kills: 0, brought: 1 } },
              },
            ],
          } as any,
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.MATCHUP.ROSTERS_HIDDEN.code });
    });
  });

  describe("setMatchupSchedule", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();
    const WHEN = "2026-09-06T02:00:00.000Z";

    function setup() {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: {
          score: 0,
          team: buildTeam({ coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" } }),
        },
        side2: {
          score: 0,
          team: buildTeam({ coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-2" } }),
        },
        save: jest.fn().mockResolvedValue(undefined),
      } as any;
      matchupRepo.findBySlugPopulated.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      return matchup;
    }

    it.each([
      ["a coach on side1", "auth0|coach-1"],
      ["a coach on side2", "auth0|coach-2"],
      ["an organizer", "auth0|owner"],
    ])("lets %s set the time", async (_label, sub) => {
      const matchup = setup();

      const result = await service.setMatchupSchedule(
        "league-1",
        "tournament-1",
        matchup.slug,
        sub,
        { scheduledDate: WHEN },
      );

      expect(matchup.scheduledDate).toEqual(new Date(WHEN));
      expect(matchup.save).toHaveBeenCalled();
      expect(result.scheduledDate).toBe(WHEN);
    });

    it("rejects someone who is neither a coach in the match nor an organizer", async () => {
      const matchup = setup();

      await expect(
        service.setMatchupSchedule(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|stranger",
          { scheduledDate: WHEN },
        ),
      ).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("rejects a coach from another match in the same tournament", async () => {
      const matchup = setup();

      await expect(
        service.setMatchupSchedule(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-3",
          { scheduledDate: WHEN },
        ),
      ).rejects.toThrow();
    });

    it("rejects a coach who has left the team", async () => {
      const matchup = setup();
      matchup.side1.team.coaches[0].leftAt = new Date();

      await expect(
        service.setMatchupSchedule(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-1",
          { scheduledDate: WHEN },
        ),
      ).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("clears the time on null", async () => {
      const matchup = setup();
      matchup.scheduledDate = new Date(WHEN);

      const result = await service.setMatchupSchedule(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        { scheduledDate: null },
      );

      expect(matchup.scheduledDate).toBeUndefined();
      expect(result.scheduledDate).toBeNull();
    });

    it("refuses a matchup that belongs to another tournament", async () => {
      const matchup = setup();
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: new Types.ObjectId() }),
      );

      await expect(
        service.setMatchupSchedule(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          { scheduledDate: WHEN },
        ),
      ).rejects.toThrow();
    });
  });

  describe("setMatchupDeadline", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const ROUND_ID = new Types.ObjectId();
    const ROUND_DEADLINE = new Date("2026-09-06T02:00:00.000Z");
    const LATER = "2026-09-09T02:00:00.000Z";

    function setup(extra: Record<string, unknown> = {}, publicStage = true) {
      const tournament = buildTournament({
        id: TOURNAMENT_ID.toString(),
        owner: "auth0|owner",
        phase: "matches",
        rounds: [
          { _id: ROUND_ID, name: "Round 1", matchDeadline: ROUND_DEADLINE },
        ],
      });
      hostedTournamentRepo.findBySlug.mockResolvedValue(tournament);
      hostedTournamentRepo.findById.mockResolvedValue(tournament);
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: new Types.ObjectId(),
        round: ROUND_ID,
        results: [],
        side1: {
          team: buildTeam({
            teamName: "Rockets",
            coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" },
          }),
        },
        side2: { team: buildTeam({ teamName: "Aqua" }) },
        save: jest.fn().mockResolvedValue(undefined),
        ...extra,
      } as any;
      matchupRepo.findBySlugPopulated.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue({
        ...buildStage({ tournamentId: TOURNAMENT_ID }),
        public: publicStage,
      } as any);
      return matchup;
    }

    const set = (deadline: string | null, sub = "auth0|owner") =>
      service.setMatchupDeadline("league-1", "tournament-1", "match-1", sub, {
        deadline,
        reason: " Hospital visit ",
      });

    it("gives one match its own deadline and logs it with the note", async () => {
      const matchup = setup();
      expect((await set(LATER)).deadline).toBe(LATER);
      expect(matchup.deadline).toEqual(new Date(LATER));
      expect(matchup.save).toHaveBeenCalled();
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|owner",
        expect.objectContaining({
          type: "match.deadline",
          summary: "Set a new deadline for Rockets vs Aqua",
          reason: "Hospital visit",
        }),
      );
    });

    it("goes back to the round's deadline on null", async () => {
      const matchup = setup({ deadline: new Date(LATER) });
      expect((await set(null)).deadline).toBe(ROUND_DEADLINE.toISOString());
      expect(matchup.deadline).toBeUndefined();
    });

    it("does not name the teams of a hidden stage in the log", async () => {
      setup({}, false);
      await set(LATER);
      expect(JSON.stringify(logWriter.record.mock.calls[0][2])).not.toContain(
        "Rockets",
      );
    });

    it("refuses the match's own coach", async () => {
      const matchup = setup();
      await expect(set(LATER, "auth0|coach-1")).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("refuses a match that already has a result", async () => {
      const matchup = setup({ winner: "side1" });
      await expect(set(LATER)).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });
  });

  describe("setMatchupNotes", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();

    function setup() {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: {
          score: 0,
          team: buildTeam({ coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" } }),
        },
        side2: {
          score: 0,
          team: buildTeam({ coach: { _id: new Types.ObjectId(), auth0Id: "auth0|coach-2" } }),
        },
        save: jest.fn().mockResolvedValue(undefined),
      } as any;
      matchupRepo.findBySlugPopulated.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      return matchup;
    }

    it.each([
      ["side1", "auth0|coach-1", "side2"],
      ["side2", "auth0|coach-2", "side1"],
    ])(
      "writes a coach's notes to %s and leaves the other side alone",
      async (side, sub, otherSide) => {
        const matchup = setup();

        await service.setMatchupNotes("league-1", "tournament-1", matchup.slug, sub, {
          notes: "  lead flutter mane  ",
        });

        expect(matchup[side].notes).toBe("lead flutter mane");
        expect(matchup[otherSide].notes).toBeUndefined();
        expect(matchup.save).toHaveBeenCalled();
      },
    );

    it("clears the notes on an empty string", async () => {
      const matchup = setup();
      matchup.side1.notes = "old";

      await service.setMatchupNotes(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|coach-1",
        { notes: "   " },
      );

      expect(matchup.side1.notes).toBeUndefined();
    });

    it("rejects an organizer who is not a coach in the match", async () => {
      const matchup = setup();

      await expect(
        service.setMatchupNotes(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          { notes: "peeking" },
        ),
      ).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });

    it("rejects a coach from another match", async () => {
      const matchup = setup();

      await expect(
        service.setMatchupNotes(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|coach-3",
          { notes: "peeking" },
        ),
      ).rejects.toThrow();
      expect(matchup.save).not.toHaveBeenCalled();
    });
  });

  describe("setMatchupAdvancement", () => {
    const TOURNAMENT_ID = new Types.ObjectId();
    const stageId = new Types.ObjectId();

    function setup() {
      hostedTournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ id: TOURNAMENT_ID.toString() }),
      );
      const matchup = {
        _id: new Types.ObjectId(),
        slug: "match-1",
        stage: stageId,
        results: [],
        side1: { score: 0 },
        side2: { score: 0 },
        winner: "draw",
        forfeit: true,
        save: jest.fn().mockResolvedValue(undefined),
      } as any;
      matchupRepo.findBySlug.mockResolvedValue(matchup);
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: TOURNAMENT_ID }),
      );
      return matchup;
    }

    it("records the side an organizer advances out of a double forfeit", async () => {
      const matchup = setup();

      const result = await service.setMatchupAdvancement(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        "side1",
      );

      expect(matchup.advances).toBe("side1");
      expect(matchup.save).toHaveBeenCalled();
      expect(advancement.applyToTournament).toHaveBeenCalledWith(TOURNAMENT_ID);
      expect(result.advances).toBe("side1");
    });

    it('stores "none" as a decision rather than as an unset field', async () => {
      const matchup = setup();

      await service.setMatchupAdvancement(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        "none",
      );

      expect(matchup.advances).toBe("none");
    });

    it("clears the override on null, putting the bracket back on the result", async () => {
      const matchup = setup();
      matchup.advances = "side2";

      const result = await service.setMatchupAdvancement(
        "league-1",
        "tournament-1",
        matchup.slug,
        "auth0|owner",
        null,
      );

      expect(matchup.advances).toBeUndefined();
      expect(result.advances).toBeNull();
    });

    it("rejects a non-organizer", async () => {
      const matchup = setup();

      await expect(
        service.setMatchupAdvancement(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|stranger",
          "side1",
        ),
      ).rejects.toThrow();
    });

    it("refuses a matchup that belongs to another tournament", async () => {
      const matchup = setup();
      stageRepo.findByIdOrNull.mockResolvedValue(
        buildStage({ _id: stageId, tournamentId: new Types.ObjectId() }),
      );

      await expect(
        service.setMatchupAdvancement(
          "league-1",
          "tournament-1",
          matchup.slug,
          "auth0|owner",
          "side1",
        ),
      ).rejects.toThrow();
    });
  });
});
