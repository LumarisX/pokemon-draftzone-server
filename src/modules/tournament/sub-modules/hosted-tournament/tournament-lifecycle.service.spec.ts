jest.mock("./tournament-outcomes", () => ({
  ...jest.requireActual("./tournament-outcomes"),
  computeTournamentOutcomes: jest.fn(),
}));

import { TransactionRunner } from "@core/database/transaction-runner";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { StageRepository } from "@modules/stage/stage.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { DraftCount } from "@modules/tier-list/tier-list.domain";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { Types } from "mongoose";
import { HostedTournament } from "./hosted-tournament.domain";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentLifecycleService } from "./tournament-lifecycle.service";
import { computeTournamentOutcomes } from "./tournament-outcomes";

const OWNER = "auth0|owner";
const ROUND_ID = new Types.ObjectId();
const TEAM_ID = new Types.ObjectId().toString();

function buildTournament(
  phase: TournamentPhase,
  overrides: Partial<ConstructorParameters<typeof HostedTournament>[0]> = {},
) {
  return new HostedTournament({
    id: "tournament-1",
    name: "Spring Cup",
    slug: "spring-cup",
    signUpDeadline: new Date("2099-01-01"),
    owner: OWNER,
    leagueId: "league-1",
    leagueSlug: "springleague",
    leagueName: "Spring League",
    staff: [{ sub: "auth0|brock", role: "organizer" }],
    tierListId: "tier-1",
    rules: [],
    stages: [],
    forfeit: { gameDiff: 1, pokemonDiff: 6 },
    diffMode: "pokemon",
    format: "Singles",
    ruleset: "Gen9 NatDex",
    draftCount: new DraftCount({ min: 1, max: 6 }),
    tierRequirements: [],
    signUpQuestions: [],
    rounds: [{ _id: ROUND_ID, name: "Week 1" }] as never,
    phase,
    ...overrides,
  });
}

describe("TournamentLifecycleService", () => {
  let log: string[];
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let stageRepo: jest.Mocked<StageRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let logWriter: jest.Mocked<TournamentLogWriter>;
  let service: TournamentLifecycleService;

  const track =
    <R>(name: string, result: R) =>
    async () => {
      log.push(name);
      return result;
    };

  function build(tournament: HostedTournament) {
    log = [];
    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament),
      transitionPhase: jest.fn(track("transitionPhase", true)),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    teamRepo = {
      countApprovedByPool: jest
        .fn()
        .mockResolvedValue({ unassigned: 0, byPool: new Map([["pool-a", 2]]) }),
      setOutcomes: jest.fn(track("setOutcomes", undefined)),
    } as unknown as jest.Mocked<TeamRepository>;
    applicationRepo = {
      countByStatuses: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;
    draftRepo = {
      findAllByTournament: jest
        .fn()
        .mockResolvedValue([{ _id: "pool-a", name: "Pool A", status: "PRE_DRAFT" }]),
    } as unknown as jest.Mocked<DraftRepository>;
    stageRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([{ _id: "stage-1" }]),
    } as unknown as jest.Mocked<StageRepository>;
    matchupRepo = {
      findUnresolvedByStages: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;
    logWriter = {
      record: jest.fn(track("log", undefined)),
    } as unknown as jest.Mocked<TournamentLogWriter>;
    const transactions = {
      run: async (work: () => Promise<unknown>) => {
        log.push("begin");
        try {
          const result = await work();
          log.push("commit");
          return result;
        } catch (error) {
          log.push("abort");
          throw error;
        }
      },
    } as unknown as TransactionRunner;
    service = new TournamentLifecycleService(
      tournamentRepo,
      teamRepo,
      applicationRepo,
      draftRepo,
      stageRepo,
      matchupRepo,
      { crowd: jest.fn().mockResolvedValue(null) } as unknown as PreseasonService,
      transactions,
      logWriter,
    );
  }

  const run = (action: Parameters<TournamentLifecycleService["transition"]>[3], sub = OWNER) =>
    service.transition("springleague", "spring-cup", sub, action, "Ready");

  beforeEach(() => {
    (computeTournamentOutcomes as jest.Mock).mockReset();
  });

  it("opens sign-ups from setup and logs the move", async () => {
    build(buildTournament("setup"));

    await expect(run("open-signups")).resolves.toEqual({ phase: "signups" });

    expect(tournamentRepo.transitionPhase).toHaveBeenCalledWith(
      "tournament-1",
      "setup",
      "signups",
      {},
    );
    expect(logWriter.record).toHaveBeenCalledWith(
      expect.anything(),
      OWNER,
      expect.objectContaining({
        type: "tournament.phase",
        summary: "Opened sign-ups",
        reason: "Ready",
        details: {
          changes: [
            { field: "phase", label: "Phase", before: "Setup", after: "Sign-Ups" },
          ],
        },
      }),
    );
    expect(log).toEqual(["begin", "transitionPhase", "log", "commit"]);
  });

  it("refuses a move from the wrong phase", async () => {
    build(buildTournament("signups"));

    await expect(run("open-signups")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
    });
    expect(tournamentRepo.transitionPhase).not.toHaveBeenCalled();
  });

  it("refuses someone who can't manage the tournament", async () => {
    build(buildTournament("setup"));

    await expect(run("open-signups", "auth0|stranger")).rejects.toMatchObject({
      code: ErrorCodes.AUTH.FORBIDDEN.code,
    });
  });

  it("aborts when another request moved the phase first", async () => {
    build(buildTournament("setup"));
    tournamentRepo.transitionPhase.mockResolvedValue(false);

    await expect(run("open-signups")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
    });
    expect(logWriter.record).not.toHaveBeenCalled();
    expect(log).toEqual(["begin", "abort"]);
  });

  it("goes back to setup only while nobody has applied", async () => {
    build(buildTournament("signups"));
    applicationRepo.countByStatuses.mockResolvedValue(1);

    await expect(run("return-to-setup")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.PHASE_BLOCKED.code,
    });

    applicationRepo.countByStatuses.mockResolvedValue(0);
    await expect(run("return-to-setup")).resolves.toEqual({ phase: "setup" });
  });

  it("locks the roster but leaves sign-ups open for substitutes", async () => {
    build(buildTournament("signups"));

    await run("lock-roster");

    expect(applicationRepo.countByStatuses).toHaveBeenCalledWith("tournament-1", [
      "pending",
    ]);
    expect(tournamentRepo.transitionPhase).toHaveBeenCalledWith(
      "tournament-1",
      "signups",
      "roster-locked",
      {},
    );
  });

  it("lists everything standing in the way of locking the roster", async () => {
    build(buildTournament("signups", { tierListId: "" }));
    applicationRepo.countByStatuses.mockResolvedValue(2);
    teamRepo.countApprovedByPool.mockResolvedValue({
      unassigned: 1,
      byPool: new Map([["pool-a", 1]]),
    });

    await expect(run("lock-roster")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.PHASE_BLOCKED.code,
      details: {
        reasons: [
          "Attach a tier list.",
          "Decide 2 pending applications.",
          "Put 1 approved team in a pool.",
          "Give Pool A at least two teams.",
        ],
      },
    });
    expect(tournamentRepo.transitionPhase).not.toHaveBeenCalled();
  });

  it("won't lock a roster with no pools", async () => {
    build(buildTournament("signups"));
    draftRepo.findAllByTournament.mockResolvedValue([]);

    await expect(run("lock-roster")).rejects.toMatchObject({
      details: { reasons: ["Create at least one pool."] },
    });
  });

  it("unlocks the roster until a pool starts", async () => {
    build(buildTournament("roster-locked"));

    await expect(run("unlock-roster")).resolves.toEqual({ phase: "signups" });

    draftRepo.findAllByTournament.mockResolvedValue([
      { _id: "pool-a", name: "Pool A", status: "IN_PROGRESS" },
    ] as never);
    await expect(run("unlock-roster")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.PHASE_BLOCKED.code,
    });
  });

  it("blocks completing the tournament while matchups have no result", async () => {
    build(buildTournament("matches"));
    matchupRepo.findUnresolvedByStages.mockResolvedValue([
      {
        slug: "m1",
        round: ROUND_ID,
        side1: { team: { teamName: "Rockets" } },
        side2: { team: { teamName: "Aqua" } },
      },
    ] as never);

    await expect(run("complete")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.PHASE_BLOCKED.code,
      details: {
        reasons: ["1 matchup has no result."],
        matchups: [{ slug: "m1", round: "Week 1", teams: ["Rockets", "Aqua"] }],
      },
    });
    expect(computeTournamentOutcomes).not.toHaveBeenCalled();
  });

  it("completes the tournament: outcomes first, then phase, results and log in one transaction", async () => {
    build(buildTournament("matches"));
    (computeTournamentOutcomes as jest.Mock).mockImplementation(async () => {
      log.push("compute");
      return {
        results: [{ teamId: TEAM_ID, placement: 1, of: 2, champion: true }],
      };
    });

    await expect(run("complete")).resolves.toEqual({ phase: "completed" });

    expect(log).toEqual([
      "compute",
      "begin",
      "transitionPhase",
      "setOutcomes",
      "log",
      "commit",
    ]);
    expect(computeTournamentOutcomes).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ final: true }),
    );
    expect(tournamentRepo.transitionPhase).toHaveBeenCalledWith(
      "tournament-1",
      "matches",
      "completed",
      {
        completedAt: expect.any(Date),
        finalOrganizers: [
          { sub: OWNER, owner: true },
          { sub: "auth0|brock", owner: false },
        ],
        visibility: "public",
      },
    );
    expect(teamRepo.setOutcomes).toHaveBeenCalledWith(
      "tournament-1",
      new Map([
        [TEAM_ID, { teamId: TEAM_ID, placement: 1, of: 2, champion: true }],
      ]),
    );
  });

  it("makes a private tournament public on completion unless kept private", async () => {
    (computeTournamentOutcomes as jest.Mock).mockResolvedValue({ results: [] });

    build(buildTournament("matches", { visibility: "private" }));
    await service.transition("springleague", "spring-cup", OWNER, "complete");
    expect(tournamentRepo.transitionPhase).toHaveBeenLastCalledWith(
      "tournament-1",
      "matches",
      "completed",
      expect.objectContaining({ visibility: "public" }),
    );

    build(buildTournament("matches", { visibility: "private" }));
    await service.transition(
      "springleague",
      "spring-cup",
      OWNER,
      "complete",
      undefined,
      "private",
    );
    expect(tournamentRepo.transitionPhase).toHaveBeenLastCalledWith(
      "tournament-1",
      "matches",
      "completed",
      expect.objectContaining({ visibility: "private" }),
    );
  });

  it("won't complete a tournament that is still drafting", async () => {
    build(buildTournament("drafting"));

    await expect(run("complete")).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
    });
  });
});
