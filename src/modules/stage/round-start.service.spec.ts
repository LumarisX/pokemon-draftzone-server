import { Types } from "mongoose";
import { RoundStartService } from "./round-start.service";

const NOW = new Date("2026-01-20T00:00:00Z");

function build(options: { moved?: boolean; season?: object } = {}) {
  const stage = { _id: new Types.ObjectId(), public: true };
  const rounds = [8, 15, 30].map((date, index) => ({
    _id: new Types.ObjectId(),
    name: `Round ${index + 1}`,
    matchDeadline: new Date(Date.UTC(2026, 0, date)),
  }));
  const tournament = {
    id: "t1",
    phase: "matches",
    rounds,
    stages: [stage],
    currentRoundIndex: 0,
    autoStart: { drafts: false, rounds: true, roundsEarly: false },
    ...options.season,
  };
  const tournamentRepo = {
    findAutoRoundIds: jest.fn(async () => ["t1"]),
    findById: jest.fn(async () => ({ ...tournament })),
    startRound: jest.fn(async (_id: string, { from }: { from: number }) => {
      if (options.moved === false) return false;
      tournament.currentRoundIndex = from + 1;
      return true;
    }),
  };
  const matchupRepo = {
    findRoundFieldsByStages: jest.fn(async () =>
      rounds.map((round) => ({
        _id: new Types.ObjectId(),
        stage: stage._id,
        round: round._id,
        side1: { team: new Types.ObjectId() },
        side2: { team: new Types.ObjectId() },
      })),
    ),
  };
  const logWriter = { record: jest.fn(async () => undefined) };
  const events = { emit: jest.fn() };
  const service = new RoundStartService(
    tournamentRepo as never,
    matchupRepo as never,
    logWriter as never,
    { run: (work: () => Promise<unknown>) => work() } as never,
    events as never,
  );
  return { service, tournament, tournamentRepo, matchupRepo, logWriter, events };
}

describe("RoundStartService", () => {
  it("catches up through every round whose turn has come and logs each", async () => {
    const { service, tournament, logWriter, events } = build();

    await expect(service.startDue(NOW)).resolves.toBe(2);

    expect(tournament.currentRoundIndex).toBe(2);
    expect(logWriter.record).toHaveBeenCalledTimes(2);
    expect(logWriter.record).toHaveBeenLastCalledWith(
      expect.anything(),
      "system",
      expect.objectContaining({
        type: "round.live",
        summary: "Started Round 3 automatically",
      }),
    );
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith("tournament.round.started", {
      tournamentId: "t1",
      roundId: String(tournament.rounds[2]._id),
    });
  });

  it("stops and logs nothing when someone else moved the round first", async () => {
    const { service, logWriter, events } = build({ moved: false });

    await expect(service.startDue(NOW)).resolves.toBe(0);
    expect(logWriter.record).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("doesn't read matches before the deadline", async () => {
    const { service, matchupRepo } = build();

    await service.startDue(new Date("2026-01-02T00:00:00Z"));
    expect(matchupRepo.findRoundFieldsByStages).not.toHaveBeenCalled();
  });

  it("describes nothing while automatic rounds are off", async () => {
    const { service, tournament } = build({
      season: { autoStart: { drafts: false, rounds: false, roundsEarly: false } },
    });
    await expect(service.describe(tournament as never)).resolves.toBeNull();
  });
});
