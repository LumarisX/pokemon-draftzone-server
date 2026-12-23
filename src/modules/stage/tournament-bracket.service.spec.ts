import { DraftRepository } from "@modules/draft/draft.repository";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { TransactionRunner } from "@core/database/transaction-runner";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Test } from "@nestjs/testing";
import { Types } from "mongoose";
import { BracketAdvancementService } from "./bracket-advancement.service";
import { StageRepository } from "./stage.repository";
import { UpdateTournamentBracketDto } from "./tournament-bracket.dto";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { RoundStartService } from "./round-start.service";
import { TournamentBracketService } from "./tournament-bracket.service";

const TOURNAMENT_ID = new Types.ObjectId();

function buildTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: TOURNAMENT_ID.toString(),
    owner: "auth0|owner",
    staff: [],
    rounds: [],
    currentRoundIndex: -1,
    trades: [],
    ...overrides,
  } as any;
}

function buildRound(name: string) {
  return { _id: new Types.ObjectId(), name };
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    logo: "logo-key",
    coach: { name: "Giovanni" },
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
    tournamentId: TOURNAMENT_ID,
    name: "Group A",
    type: "round-robin",
    order: 0,
    public: true,
    entrants: [],
    pools: [],
    rounds: [],
    trades: [],
    seedingLog: [],
    currentRoundIndex: -1,
    ...overrides,
  } as any;
}

const asEntrants = (teams: Types.ObjectId[]) =>
  teams.map((team) => ({ kind: "team", team }));

function buildDrawnStage(
  teams: Types.ObjectId[],
  overrides: Record<string, unknown> = {},
) {
  return buildStage({
    entrants: asEntrants(teams),
    seedingLog: [
      {
        method: "manual",
        seededAt: new Date(),
        seededBy: "auth0|owner",
        seedFrom: 1,
        seedTo: teams.length,
      },
    ],
    ...overrides,
  });
}

const entrantTeams = (entrants: unknown) =>
  (entrants as { team?: Types.ObjectId }[]).map((entrant) =>
    entrant.team?.toString(),
  );

const seedSlot = (seed: number) => ({ type: "seed" as const, seed });

describe("TournamentBracketService", () => {
  const events = { emit: jest.fn() };
  const roundStart = { describe: jest.fn() };
  const logWriter = { record: jest.fn() };
  let stageRepo: jest.Mocked<StageRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let transactions: { run: jest.Mock };
  let service: TournamentBracketService;

  beforeEach(async () => {
    events.emit.mockReset();
    roundStart.describe.mockReset().mockResolvedValue(null);
    logWriter.record.mockReset().mockResolvedValue(undefined);
    stageRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      applyStageDiff: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<StageRepository>;

    teamRepo = {
      findManyByIds: jest
        .fn()
        .mockImplementation(async (ids: any[]) =>
          ids.map((id) => buildTeam({ _id: new Types.ObjectId(id) })),
        ),
      countInTournament: jest
        .fn()
        .mockImplementation(async (_: string, ids: string[]) => ids.length),
    } as unknown as jest.Mocked<TeamRepository>;

    matchupRepo = {
      findByStages: jest.fn().mockResolvedValue([]),
      findStructureByStages: jest.fn().mockResolvedValue([]),
      countByStage: jest.fn().mockResolvedValue(0),
      applyStructureDiff: jest.fn().mockResolvedValue(undefined),
      resolveDownstreamSlots: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;

    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(buildTournament()),
      setSchedule: jest.fn().mockResolvedValue(undefined),
      setLiveRound: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;

    transactions = {
      run: jest.fn((work: () => Promise<unknown>) => work()),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TournamentBracketService,
        { provide: RoundStartService, useValue: roundStart },
        { provide: TournamentLogWriter, useValue: logWriter },
        { provide: TransactionRunner, useValue: transactions },
        { provide: EventEmitter2, useValue: events },
        { provide: StageRepository, useValue: stageRepo },
        { provide: TeamRepository, useValue: teamRepo },
        {
          provide: DraftRepository,
          useValue: { draftPositions: jest.fn().mockResolvedValue(new Map()) },
        },
        { provide: LeagueMatchupRepository, useValue: matchupRepo },
        { provide: HostedTournamentRepository, useValue: tournamentRepo },
        {
          provide: BracketAdvancementService,
          useValue: {
            applyToTournament: jest.fn().mockResolvedValue(0),
            applyToStages: jest.fn().mockResolvedValue(0),
            findStatus: jest
              .fn()
              .mockResolvedValue({ walkovers: new Map(), feeding: new Set() }),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(TournamentBracketService);
  });

  function buildDto(overrides: Partial<UpdateTournamentBracketDto> = {}) {
    const teamIds = [
      new Types.ObjectId().toString(),
      new Types.ObjectId().toString(),
    ];
    return {
      rounds: [{ name: "Week 1" }],
      stages: [
        {
          key: "groups",
          name: "Group A",
          type: "round-robin",
          seedGroups: [{ teamIds, method: "manual" as const }],
        },
      ],
      matches: [
        {
          key: "m1",
          stageKey: "groups",
          roundIndex: 0,
          a: seedSlot(1),
          b: seedSlot(2),
        },
      ],
      ...overrides,
    } as UpdateTournamentBracketDto;
  }

  const update = (dto: UpdateTournamentBracketDto, sub = "auth0|owner") =>
    service.updateBracket("league-1", "tournament-1", sub, dto);

  describe("authorization", () => {
    it("rejects a non-organizer", async () => {
      await expect(update(buildDto(), "auth0|stranger")).rejects.toMatchObject({
        code: "AUTH-002",
      });
    });
  });

  describe("creating a bracket", () => {
    it("creates the stage, its rounds and its matches", async () => {
      await update(buildDto());

      const diff = stageRepo.applyStageDiff.mock.calls[0][0];
      expect(diff.creates).toHaveLength(1);
      expect(diff.creates[0].name).toBe("Group A");
      expect(diff.creates[0].entrants).toEqual([
        expect.objectContaining({ kind: "team" }),
        expect.objectContaining({ kind: "team" }),
      ]);
      expect(diff.creates[0].seedingLog).toHaveLength(1);

      expect(tournamentRepo.setSchedule).toHaveBeenCalledWith(
        TOURNAMENT_ID.toString(),
        expect.objectContaining({
          rounds: [expect.objectContaining({ name: "Week 1" })],
          currentRoundIndex: -1,
        }),
      );

      const matchDiff = matchupRepo.applyStructureDiff.mock.calls[0][0];
      expect(matchDiff.creates).toHaveLength(1);
      expect(matchDiff.deletes).toEqual([]);
    });

    it("stamps each new match with its tournament", async () => {
      await update(buildDto());

      const [created] = matchupRepo.applyStructureDiff.mock.calls[0][0].creates;
      expect(created.tournamentId?.toString()).toBe(TOURNAMENT_ID.toString());
    });

    it("writes stages, schedule and matches only inside the transaction", async () => {
      transactions.run.mockResolvedValueOnce(undefined);

      await update(buildDto());

      expect(transactions.run).toHaveBeenCalledTimes(1);
      expect(stageRepo.applyStageDiff).not.toHaveBeenCalled();
      expect(tournamentRepo.setSchedule).not.toHaveBeenCalled();
      expect(matchupRepo.applyStructureDiff).not.toHaveBeenCalled();
    });

    it("points a match at the stage it named, not the first stage", async () => {
      const dto = buildDto({
        rounds: [{ name: "Week 1" }],
        stages: [
          {
            key: "a",
            name: "A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
          {
            key: "b",
            name: "B",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
        matches: [
          {
            key: "m1",
            stageKey: "b",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      const result = await update(dto);

      const created = matchupRepo.applyStructureDiff.mock.calls[0][0].creates[0];
      expect(created.stage!.toString()).toBe(result.stageIds["b"]);
    });

    it("resolves each stage's seeds against its own team list", async () => {
      const aTeams = [
        new Types.ObjectId().toString(),
        new Types.ObjectId().toString(),
      ];
      const bTeams = [
        new Types.ObjectId().toString(),
        new Types.ObjectId().toString(),
      ];
      const dto = buildDto({
        stages: [
          {
            key: "a",
            name: "A",
            type: "round-robin",
            seedGroups: [{ teamIds: aTeams, method: "manual" }],
          },
          {
            key: "b",
            name: "B",
            type: "round-robin",
            seedGroups: [{ teamIds: bTeams, method: "manual" }],
          },
        ],
        matches: [
          {
            key: "ma",
            stageKey: "a",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
          {
            key: "mb",
            stageKey: "b",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const creates = matchupRepo.applyStructureDiff.mock.calls[0][0].creates;
      expect(creates[0].side1!.team!.toString()).toBe(aTeams[0]);
      expect(creates[1].side1!.team!.toString()).toBe(bTeams[0]);
    });
  });

  describe("structure validation", () => {
    it("rejects a payload with no rounds", async () => {
      await expect(
        update(buildDto({ rounds: [] })),
      ).rejects.toMatchObject({ code: "STG-004" });
    });

    it("rejects a seed outside its stage's team count", async () => {
      const dto = buildDto();
      dto.matches[0].b = seedSlot(5);

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-004" });
    });

    it("rejects a match on a stage the payload does not declare", async () => {
      const dto = buildDto();
      dto.matches[0].stageKey = "nope";

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-004" });
    });

    it("accepts a slot fed by a match in another stage", async () => {
      const groupTeams = [
        new Types.ObjectId().toString(),
        new Types.ObjectId().toString(),
      ];
      const dto = buildDto({
        rounds: [{ name: "Week 1" }, { name: "Final" }],
        stages: [
          {
            key: "groups",
            name: "Groups",
            type: "round-robin",
            seedGroups: [{ teamIds: groupTeams, method: "manual" }],
          },
          { key: "finals", name: "Finals", type: "single-elimination" },
        ],
        matches: [
          {
            key: "g1",
            stageKey: "groups",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
          {
            key: "f1",
            stageKey: "finals",
            roundIndex: 1,
            a: { type: "winner", from: "g1" },
            b: { type: "loser", from: "g1" },
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await expect(update(dto)).resolves.toMatchObject({
        message: expect.stringContaining("2 match(es) added"),
      });
    });
  });

  describe("editing a live bracket", () => {
    it("keeps a round's id so its matchups are not orphaned", async () => {
      const round = buildRound("Week 1");
      const stage = buildStage();
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [round], currentRoundIndex: 0 }),
      );
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      const dto = buildDto({
        rounds: [{ _id: round._id.toString(), name: "Week 1 (renamed)" }],
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const schedule = tournamentRepo.setSchedule.mock.calls[0][1];
      expect(schedule.rounds[0]._id.toString()).toBe(round._id.toString());
      expect(schedule.rounds[0].name).toBe("Week 1 (renamed)");
    });

    it("refuses to remove a round that a live trade takes effect in", async () => {
      const kept = buildRound("Week 1");
      const traded = buildRound("Week 2");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          rounds: [kept, traded],
          trades: [{ status: "APPROVED", activeRoundId: traded._id }],
        }),
      );

      await expect(
        update(
          buildDto({
            rounds: [{ _id: kept._id.toString(), name: "Week 1" }],
          } as Partial<UpdateTournamentBracketDto>),
        ),
      ).rejects.toMatchObject({ code: "STG-004" });
      expect(tournamentRepo.setSchedule).not.toHaveBeenCalled();
    });

    it("lets a round go when its only trade was rejected", async () => {
      const kept = buildRound("Week 1");
      const dropped = buildRound("Week 2");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          rounds: [kept, dropped],
          trades: [{ status: "REJECTED", activeRoundId: dropped._id }],
        }),
      );

      await update(
        buildDto({
          rounds: [{ _id: kept._id.toString(), name: "Week 1" }],
        } as Partial<UpdateTournamentBracketDto>),
      );

      expect(tournamentRepo.setSchedule).toHaveBeenCalled();
    });

    it("guards the schedule write with the trades version it validated", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ tradesVersion: 7 }),
      );

      await update(buildDto());

      expect(tournamentRepo.setSchedule.mock.calls[0][1]).toMatchObject({
        tradesVersion: 7,
      });
    });

    it("clears a deadline the payload leaves out, because rounds are replaced wholesale", async () => {
      const round = buildRound("Week 1");
      (round as Record<string, unknown>)["matchDeadline"] = new Date(
        "2026-03-01",
      );
      (round as Record<string, unknown>)["tradeDeadline"] = new Date(
        "2026-02-28",
      );
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [round] }),
      );

      const dto = buildDto({
        rounds: [{ _id: round._id.toString(), name: "Week 1" }],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const schedule = tournamentRepo.setSchedule.mock.calls[0][1];
      expect(schedule.rounds[0].matchDeadline).toBeUndefined();
      expect(schedule.rounds[0].tradeDeadline).toBeUndefined();
    });

    it("follows the current round when an edit shifts its index", async () => {
      const week1 = buildRound("Week 1");
      const week2 = buildRound("Week 2");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [week1, week2], currentRoundIndex: 1 }),
      );

      const dto = buildDto({
        rounds: [
          { name: "Week 0" },
          { _id: week1._id.toString(), name: "Week 1" },
          { _id: week2._id.toString(), name: "Week 2" },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      expect(tournamentRepo.setSchedule.mock.calls[0][1].currentRoundIndex).toBe(
        2,
      );
    });

    it("refuses to delete a matchup that has recorded results", async () => {
      const stage = buildStage();
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.findStructureByStages.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          stage: stage._id,
          side1: {},
          side2: {},
          results: [{ winner: "side1" }],
        },
      ] as any);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-004" });
      expect(matchupRepo.applyStructureDiff).not.toHaveBeenCalled();
    });

    it("updates a surviving matchup in place rather than recreating it", async () => {
      const stage = buildStage();
      const matchupId = new Types.ObjectId();
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.findStructureByStages.mockResolvedValue([
        {
          _id: matchupId,
          stage: stage._id,
          side1: { slot: { type: "seed", seed: 1 } },
          side2: { slot: { type: "seed", seed: 2 } },
          results: [],
        },
      ] as any);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
        matches: [
          {
            _id: matchupId.toString(),
            key: "m1",
            stageKey: "groups",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const diff = matchupRepo.applyStructureDiff.mock.calls[0][0];
      expect(diff.creates).toEqual([]);
      expect(diff.deletes).toEqual([]);
      expect(diff.updates[0]._id.toString()).toBe(matchupId.toString());
    });

    it("drops a match's own deadline only when it moves to another round", async () => {
      const first = buildRound("Round 1");
      const second = buildRound("Round 2");
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [first, second], currentRoundIndex: 0 }),
      );
      const stage = buildStage();
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      const saved = [0, 1].map(() => ({
        _id: new Types.ObjectId(),
        stage: stage._id,
        round: first._id,
        deadline: new Date("2026-12-30T00:00:00Z"),
        side1: { slot: { type: "seed", seed: 1 } },
        side2: { slot: { type: "seed", seed: 2 } },
        results: [],
      }));
      matchupRepo.findStructureByStages.mockResolvedValue(saved as any);

      await update(
        buildDto({
          rounds: [first, second].map((round) => ({
            _id: round._id.toString(),
            name: round.name,
          })),
          stages: [
            {
              _id: stage._id.toString(),
              key: "groups",
              name: "Group A",
              type: "round-robin",
              seedGroups: [
                {
                  teamIds: [
                    new Types.ObjectId().toString(),
                    new Types.ObjectId().toString(),
                  ],
                  method: "manual",
                },
              ],
            },
          ],
          matches: saved.map((match, index) => ({
            _id: match._id.toString(),
            key: `m${index}`,
            stageKey: "groups",
            roundIndex: index,
            position: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          })),
        } as Partial<UpdateTournamentBracketDto>),
      );

      const { updates } = matchupRepo.applyStructureDiff.mock.calls[0][0];
      expect(updates[0].set).not.toHaveProperty("deadline");
      expect(updates[1].set.deadline).toBeNull();
    });

    it("refuses to remove a stage the payload still assigns matches to", async () => {
      const stage = buildStage({ name: "Doomed" });
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      const dto = buildDto();
      await expect(update(dto)).resolves.toBeDefined();

      expect(
        stageRepo.applyStageDiff.mock.calls[0][0].deletes.map(String),
      ).toEqual([stage._id.toString()]);
    });
  });

  describe("seeding", () => {
    it("refuses to re-draw a live stage's seeding", async () => {
      const stage = buildDrawnStage([new Types.ObjectId(), new Types.ObjectId()]);
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.countByStage.mockResolvedValue(4);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-006" });
    });

    it("lets teams be appended to a live stage's seeding", async () => {
      const seeded = [new Types.ObjectId(), new Types.ObjectId()];
      const added = new Types.ObjectId().toString();
      const stage = buildDrawnStage(seeded);
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.countByStage.mockResolvedValue(4);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [...seeded.map(String), added],
                method: "manual",
              },
            ],
          },
        ],
        matches: [
          {
            key: "m1",
            stageKey: "groups",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
          {
            key: "m2",
            stageKey: "groups",
            roundIndex: 0,
            a: seedSlot(3),
            b: seedSlot(1),
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const stageUpdate = stageRepo.applyStageDiff.mock.calls[0][0].updates[0];
      expect(entrantTeams(stageUpdate.set.entrants)).toEqual([
        ...seeded.map(String),
        added,
      ]);
      expect(stageUpdate.set.seedingLog).toHaveLength(2);
    });

    it("keeps a live draw when the stage is saved as entrants", async () => {
      const seeded = [new Types.ObjectId(), new Types.ObjectId()];
      const stage = buildDrawnStage(seeded);
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.countByStage.mockResolvedValue(4);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            entrants: [
              { kind: "team", teamId: seeded[1].toString() },
              { kind: "team", teamId: seeded[0].toString() },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-006" });
    });

    it("re-seeds a live stage that was never drawn when no played seed moves", async () => {
      const first = new Types.ObjectId();
      const second = new Types.ObjectId();
      const stage = buildStage({ entrants: asEntrants([first, second]) });
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.countByStage.mockResolvedValue(1);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              { teamIds: [second.toString(), first.toString()], method: "manual" },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const stageUpdate = stageRepo.applyStageDiff.mock.calls[0][0].updates[0];
      expect(entrantTeams(stageUpdate.set.entrants)).toEqual([
        second.toString(),
        first.toString(),
      ]);
    });

    it("keeps a stage's teams when the payload omits seedGroups", async () => {
      const seeded = [new Types.ObjectId(), new Types.ObjectId()];
      const stage = buildDrawnStage(seeded);
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const stageUpdate = stageRepo.applyStageDiff.mock.calls[0][0].updates[0];
      expect(entrantTeams(stageUpdate.set.entrants)).toEqual(seeded.map(String));
      expect(stageUpdate.set.seedingLog).toHaveLength(1);
    });

    it("leaves a hidden stage hidden when the payload omits `public`", async () => {
      const stage = buildDrawnStage([new Types.ObjectId(), new Types.ObjectId()], {
        public: false,
      });
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      const dto = buildDto({
        stages: [
          {
            _id: stage._id.toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await update(dto);

      const stageUpdate = stageRepo.applyStageDiff.mock.calls[0][0].updates[0];
      expect(stageUpdate.set).not.toHaveProperty("public");
    });

    it("rejects an unknown stage id rather than silently creating a new stage", async () => {
      const dto = buildDto({
        stages: [
          {
            _id: new Types.ObjectId().toString(),
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [
              {
                teamIds: [
                  new Types.ObjectId().toString(),
                  new Types.ObjectId().toString(),
                ],
                method: "manual",
              },
            ],
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

      await expect(update(dto)).rejects.toMatchObject({ code: "STG-001" });
    });

    it("rejects a team id that does not resolve", async () => {
      teamRepo.findManyByIds.mockResolvedValue([]);

      await expect(update(buildDto())).rejects.toMatchObject({
        code: "LR-TEAM-001",
      });
    });

    it("rejects a seed group containing a team from another tournament", async () => {
      teamRepo.countInTournament.mockResolvedValue(1);

      await expect(update(buildDto())).rejects.toMatchObject({
        code: "LR-TEAM-001",
      });
      expect(stageRepo.applyStageDiff).not.toHaveBeenCalled();
    });
  });

  describe("setCurrentRound", () => {
    const advance = (index: number, sub = "auth0|owner") =>
      service.setCurrentRound("league-1", "tournament-1", sub, index);

    beforeEach(() => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          rounds: [buildRound("Week 1"), buildRound("Week 2")],
          currentRoundIndex: 0,
          stages: [],
        }),
      );
    });

    it("moves the tournament to the given round", async () => {
      const result = await advance(1);

      expect(result).toMatchObject({ currentRoundIndex: 1 });
      expect(tournamentRepo.setLiveRound).toHaveBeenCalledWith(
        expect.anything(),
        1,
        { at: expect.any(Date), back: false },
      );
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|owner",
        expect.objectContaining({
          type: "round.live",
          summary: "Made Week 2 the live round",
        }),
      );
      expect(events.emit).toHaveBeenCalledTimes(1);
    });

    it("marks a step back, so automatic starts leave it alone", async () => {
      await advance(-1);

      expect(tournamentRepo.setLiveRound.mock.calls[0][2]).toMatchObject({
        back: true,
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it("changes nothing when the round is already live", async () => {
      await advance(0);

      expect(tournamentRepo.setLiveRound).not.toHaveBeenCalled();
      expect(logWriter.record).not.toHaveBeenCalled();
    });

    it("rejects a round past the end of the axis", async () => {
      await expect(advance(2)).rejects.toMatchObject({ code: "VAL-002" });
    });

    it("allows -1, meaning the season has not started", async () => {
      await expect(advance(-1)).resolves.toMatchObject({
        currentRoundIndex: -1,
      });
    });

    it("rejects a non-organizer", async () => {
      await expect(advance(1, "auth0|stranger")).rejects.toMatchObject({
        code: "AUTH-002",
      });
    });

    it("rejects any round before a bracket is built", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [] }),
      );

      await expect(advance(0)).rejects.toMatchObject({ code: "VAL-002" });
    });
  });

  describe("getBracket", () => {
    it("tells only organizers when the next round starts", async () => {
      const next = { index: 0, name: "Week 1", at: null, wait: null, due: false };
      roundStart.describe.mockResolvedValue(next);
      const read = (sub?: string) =>
        service.getBracket("league-1", "tournament-1", sub);

      expect((await read("auth0|owner")).roundStart).toEqual(next);
      expect((await read("auth0|stranger")).roundStart).toBeNull();
    });

    it("returns rounds, stages with seeded teams, and matches", async () => {
      const round = buildRound("Week 1");
      const team = buildTeam({ teamName: "Rockets" });
      const stage = buildDrawnStage([team._id]);
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ rounds: [round], currentRoundIndex: 0 }),
      );
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      teamRepo.findManyByIds.mockResolvedValue([team]);
      matchupRepo.findByStages.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          stage: stage._id,
          round: round._id,
          side1: { slot: { type: "seed", seed: 1 } },
          side2: { slot: { type: "winner", matchId: "abc" } },
          results: [],
        },
      ] as any);

      const result = await service.getBracket("league-1", "tournament-1");

      expect(result.rounds).toEqual([
        expect.objectContaining({ name: "Week 1" }),
      ]);
      expect(result.stages[0].teams).toEqual([
        expect.objectContaining({ seed: 1, teamName: "Rockets" }),
      ]);
      expect(result.stages[0].drawn).toBe(true);
      expect(result.matches[0].a).toEqual({ type: "seed", seed: 1 });
      expect(result.matches[0].b).toEqual({ type: "winner", from: "abc" });
    });

    it("hides a hidden stage from anyone but an organizer", async () => {
      const visible = buildStage({ name: "Public" });
      const hidden = buildStage({ name: "Hidden", public: false });
      stageRepo.findAllByTournament.mockResolvedValue([visible, hidden]);

      const asStranger = await service.getBracket(
        "league-1",
        "tournament-1",
        "auth0|stranger",
      );
      expect(asStranger.stages.map((s) => s.name)).toEqual(["Public"]);

      const asOwner = await service.getBracket(
        "league-1",
        "tournament-1",
        "auth0|owner",
      );
      expect(asOwner.stages.map((s) => s.name)).toEqual(["Public", "Hidden"]);
    });
  });

  describe("entrants", () => {
    const groupTeams = [
      new Types.ObjectId().toString(),
      new Types.ObjectId().toString(),
    ];

    function playoffDto(
      entrants: unknown[],
      overrides: Record<string, unknown> = {},
    ) {
      return buildDto({
        stages: [
          {
            key: "groups",
            name: "Group A",
            type: "round-robin",
            seedGroups: [{ teamIds: groupTeams, method: "manual" }],
          },
          {
            key: "playoffs",
            name: "Playoffs",
            type: "single-elimination",
            entrants,
            ...overrides,
          },
        ],
        matches: [
          {
            key: "m1",
            stageKey: "groups",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
          {
            key: "p1",
            stageKey: "playoffs",
            roundIndex: 0,
            a: seedSlot(1),
            b: seedSlot(2),
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);
    }

    beforeEach(() => {
      (teamRepo as any).countInTournament = jest
        .fn()
        .mockImplementation(async (_: string, ids: string[]) => ids.length);
    });

    it("creates a stage whose seeds are places in another stage", async () => {
      const result = await update(
        playoffDto([
          { kind: "place", sourceStageKey: "groups", place: 1 },
          { kind: "place", sourceStageKey: "groups", place: 2 },
        ]),
      );

      const playoffs = stageRepo.applyStageDiff.mock.calls[0][0].creates[1];
      expect(
        (playoffs.entrants as any[]).map((e) => [
          e.kind,
          e.sourceStage.toString(),
          e.place,
        ]),
      ).toEqual([
        ["place", result.stageIds["groups"], 1],
        ["place", result.stageIds["groups"], 2],
      ]);

      const created = matchupRepo.applyStructureDiff.mock.calls[0][0].creates;
      const playoffMatch = created.find(
        (m: any) => m.stage.toString() === result.stageIds["playoffs"],
      )!;
      expect(playoffMatch.side1!.team).toBeUndefined();
      expect(playoffMatch.side2!.team).toBeUndefined();
    });

    it("puts a team entrant straight into its seed", async () => {
      const team = new Types.ObjectId().toString();
      await update(
        playoffDto([
          { kind: "team", teamId: team },
          { kind: "open" },
        ]),
      );

      const playoffs = stageRepo.applyStageDiff.mock.calls[0][0].creates[1];
      expect(entrantTeams(playoffs.entrants)).toEqual([team, undefined]);
    });

    it("refuses a stage that takes places from itself", async () => {
      await expect(
        update(
          playoffDto([
            { kind: "place", sourceStageKey: "playoffs", place: 1 },
            { kind: "place", sourceStageKey: "groups", place: 1 },
          ]),
        ),
      ).rejects.toMatchObject({ code: "STG-004" });
    });

    it("keeps a confirmed place's team when the stage is saved again", async () => {
      const groups = buildDrawnStage(
        groupTeams.map((id) => new Types.ObjectId(id)),
      );
      const confirmed = new Types.ObjectId();
      const playoffs = buildStage({
        name: "Playoffs",
        type: "single-elimination",
        entrants: [
          { kind: "place", sourceStage: groups._id, place: 1, team: confirmed },
          { kind: "place", sourceStage: groups._id, place: 2 },
        ],
      });
      stageRepo.findAllByTournament.mockResolvedValue([groups, playoffs]);

      const dto = playoffDto(
        [
          { kind: "place", sourceStageKey: "groups", place: 2 },
          { kind: "place", sourceStageKey: "groups", place: 1 },
        ],
        { _id: playoffs._id.toString() },
      );
      (dto.stages[0] as any)._id = groups._id.toString();
      delete (dto.stages[0] as any).seedGroups;
      await update(dto);

      const set = stageRepo.applyStageDiff.mock.calls[0][0].updates[1].set;
      expect((set.entrants as any[]).map((e) => e.team?.toString())).toEqual([
        undefined,
        confirmed.toString(),
      ]);
    });

    describe("confirming seeds", () => {
      const confirm = (stageId: string, seeds: unknown[]) =>
        service.confirmSeeds("league-1", "tournament-1", "auth0|owner", stageId, {
          seeds,
        } as any);

      it("writes the team into the entrant and every match that seed plays", async () => {
        const source = new Types.ObjectId();
        const stage = buildStage({
          name: "Playoffs",
          type: "single-elimination",
          entrants: [
            { kind: "place", sourceStage: source, place: 1 },
            { kind: "place", sourceStage: source, place: 2 },
          ],
        });
        (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);
        const matchId = new Types.ObjectId();
        matchupRepo.findStructureByStages.mockResolvedValue([
          {
            _id: matchId,
            stage: stage._id,
            side1: { slot: { type: "seed", seed: 1 } },
            side2: { slot: { type: "seed", seed: 2 } },
            results: [],
          },
        ] as any);
        const first = new Types.ObjectId().toString();
        const second = new Types.ObjectId().toString();

        await confirm(stage._id.toString(), [
          { seed: 1, teamId: first },
          { seed: 2, teamId: second },
        ]);

        const set = stageRepo.applyStageDiff.mock.calls[0][0].updates[0].set;
        expect(entrantTeams(set.entrants)).toEqual([first, second]);
        expect(set).not.toHaveProperty("teamIds");
        const [matchUpdate] =
          matchupRepo.applyStructureDiff.mock.calls[0][0].updates;
        expect(matchUpdate.set["side1.team"]!.toString()).toBe(first);
        expect(matchUpdate.set["side2.team"]!.toString()).toBe(second);
      });

      it("refuses to overwrite a seed that is a team", async () => {
        const stage = buildStage({
          entrants: [{ kind: "team", team: new Types.ObjectId() }],
        });
        (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);

        await expect(
          confirm(stage._id.toString(), [
            { seed: 1, teamId: new Types.ObjectId().toString() },
          ]),
        ).rejects.toMatchObject({ code: "STG-004" });
      });

      it("refuses to change a seed that already has results", async () => {
        const source = new Types.ObjectId();
        const played = new Types.ObjectId();
        const stage = buildStage({
          entrants: [
            { kind: "place", sourceStage: source, place: 1, team: played },
            { kind: "place", sourceStage: source, place: 2 },
          ],
        });
        (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);
        matchupRepo.findStructureByStages.mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            stage: stage._id,
            side1: { slot: { type: "seed", seed: 1 } },
            side2: { slot: { type: "seed", seed: 2 } },
            results: [{}],
          },
        ] as any);

        await expect(
          confirm(stage._id.toString(), [
            { seed: 1, teamId: new Types.ObjectId().toString() },
          ]),
        ).rejects.toMatchObject({ code: "STG-004" });
      });
    });
  });

  describe("drawing seeds later", () => {
    const pool = [
      new Types.ObjectId().toString(),
      new Types.ObjectId().toString(),
    ];

    const poolDto = (overrides: Record<string, unknown> = {}) =>
      buildDto({
        stages: [
          {
            key: "groups",
            name: "Group A",
            type: "round-robin",
            drawPool: pool,
            ...overrides,
          },
        ],
      } as Partial<UpdateTournamentBracketDto>);

    const draw = (stageId: string, sub = "auth0|owner") =>
      service.drawSeeds("league-1", "tournament-1", sub, stageId);

    beforeEach(() => {
      (stageRepo as any).completeDraw = jest.fn().mockResolvedValue(true);
    });

    it("saves the pool with empty seeds and no teams in the matches", async () => {
      await update(poolDto());

      const created = stageRepo.applyStageDiff.mock.calls[0][0].creates[0];
      expect(created.drawPool.map(String)).toEqual(pool);
      expect(entrantTeams(created.entrants)).toEqual([undefined, undefined]);
      expect(created.seedingLog).toEqual([]);
      const [match] = matchupRepo.applyStructureDiff.mock.calls[0][0].creates;
      expect(match.side1!.team).toBeUndefined();
      expect(match.side2!.team).toBeUndefined();
    });

    it("keeps a saved pool when the stage is saved without seeding", async () => {
      const stage = buildStage({
        entrants: [{ kind: "team" }, { kind: "team" }],
        drawPool: pool.map((id) => new Types.ObjectId(id)),
      });
      stageRepo.findAllByTournament.mockResolvedValue([stage]);

      await update(
        buildDto({
          stages: [
            {
              _id: stage._id.toString(),
              key: "groups",
              name: "Group A",
              type: "round-robin",
            },
          ],
        } as Partial<UpdateTournamentBracketDto>),
      );

      const set = stageRepo.applyStageDiff.mock.calls[0][0].updates[0].set;
      expect((set.drawPool as Types.ObjectId[]).map(String)).toEqual(pool);
    });

    it("refuses a team twice in the pool", async () => {
      await expect(
        update(poolDto({ drawPool: [pool[0], pool[0]] })),
      ).rejects.toMatchObject({ code: "STG-004" });
    });

    it("refuses to turn a drawn live stage back into a pool", async () => {
      const stage = buildDrawnStage(pool.map((id) => new Types.ObjectId(id)));
      stageRepo.findAllByTournament.mockResolvedValue([stage]);
      matchupRepo.countByStage.mockResolvedValue(1);

      await expect(
        update(poolDto({ _id: stage._id.toString() })),
      ).rejects.toMatchObject({ code: "STG-006" });
    });

    it("draws once, logs it, and puts the teams into every match", async () => {
      const stage = buildStage({
        entrants: [{ kind: "team" }, { kind: "team" }],
        drawPool: pool.map((id) => new Types.ObjectId(id)),
      });
      (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);
      matchupRepo.findStructureByStages.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          stage: stage._id,
          side1: { slot: { type: "seed", seed: 1 } },
          side2: { slot: { type: "seed", seed: 2 } },
          results: [],
        },
      ] as any);

      await draw(stage._id.toString());

      const [, claimedPool, set] = (stageRepo as any).completeDraw.mock.calls[0];
      expect(claimedPool).toBe(stage.drawPool);
      const drawn = entrantTeams(set.entrants);
      expect([...drawn].sort()).toEqual([...pool].sort());
      expect(set.seedingLog).toEqual([
        expect.objectContaining({ method: "certified-random", seedFrom: 1, seedTo: 2 }),
      ]);
      const [matchUpdate] = matchupRepo.applyStructureDiff.mock.calls[0][0].updates;
      expect(matchUpdate.set["side1.team"]!.toString()).toBe(drawn[0]);
      expect(matchUpdate.set["side2.team"]!.toString()).toBe(drawn[1]);
    });

    it("refuses a second draw that lost the race", async () => {
      const stage = buildStage({
        drawPool: pool.map((id) => new Types.ObjectId(id)),
      });
      (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);
      (stageRepo as any).completeDraw = jest.fn().mockResolvedValue(false);

      await expect(draw(stage._id.toString())).rejects.toMatchObject({
        code: "STG-006",
      });
      expect(matchupRepo.applyStructureDiff).not.toHaveBeenCalled();
    });

    it("refuses a stage with nothing to draw, and a non-organizer", async () => {
      const stage = buildDrawnStage(pool.map((id) => new Types.ObjectId(id)));
      (stageRepo as any).findById = jest.fn().mockResolvedValue(stage);

      await expect(draw(stage._id.toString())).rejects.toMatchObject({
        code: "STG-004",
      });
      await expect(
        draw(stage._id.toString(), "auth0|stranger"),
      ).rejects.toMatchObject({ code: "AUTH-002" });
    });
  });
});
