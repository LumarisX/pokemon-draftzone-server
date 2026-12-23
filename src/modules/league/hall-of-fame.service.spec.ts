import { Types } from "mongoose";
import { HallOfFameService } from "./hall-of-fame.service";

describe("HallOfFameService", () => {
  const stage = {
    _id: new Types.ObjectId(),
    type: "round-robin",
    entrants: [],
  };

  function build(league: Record<string, unknown> = {}) {
    const audience = {
      visible: jest.fn(
        async (tournaments: { visibility: string }[], sub?: string) =>
          tournaments.filter(
            (tournament) =>
              tournament.visibility !== "private" || sub === "auth0|member",
          ),
      ),
    };
    const tournament = {
      visibility: "public",
      id: "t1",
      slug: "spring-cup",
      name: "Spring Cup",
      stages: [stage],
      trades: [],
      rounds: [],
      forfeit: { gameDiff: 0 },
      effectiveStandingsRules: () => [],
    };
    const fingerprint = { latest: new Date("2026-11-01T00:00:00Z"), count: 3 };
    const matchupRepo = {
      fingerprintsByStages: jest.fn(async () => [
        { stageId: stage._id.toString(), ...fingerprint },
      ]),
      findByStages: jest.fn().mockResolvedValue([]),
      findAdvancementFieldsByStages: jest.fn().mockResolvedValue([]),
    };
    const service = new HallOfFameService(
      {
        findBySlug: jest
          .fn()
          .mockResolvedValue({ name: "PDZ", slug: "pdz", owner: "auth0|owner", ...league }),
      } as never,
      { findAllByLeague: jest.fn().mockResolvedValue([tournament]) } as never,
      {
        findAllByTournament: jest.fn().mockResolvedValue([]),
        findManyByIds: jest.fn().mockResolvedValue([]),
      } as never,
      {
        findAllByTournament: jest.fn().mockResolvedValue([stage]),
        teamIdsInSeedOrder: jest.fn().mockReturnValue([]),
      } as never,
      matchupRepo as never,
      { crowd: jest.fn().mockResolvedValue(null) } as never,
      { displayNamesFor: jest.fn().mockResolvedValue(new Map()) } as never,
      audience as never,
      { draftPositions: jest.fn().mockResolvedValue(new Map()) } as never,
    );
    return { service, matchupRepo, fingerprint, tournament, audience };
  }

  it("reuses a running season's achievements until its matchups change", async () => {
    const { service, matchupRepo, fingerprint } = build();

    await service.getHallOfFame("pdz");
    await service.getHallOfFame("pdz");
    expect(matchupRepo.findByStages).toHaveBeenCalledTimes(1);

    fingerprint.latest = new Date("2026-11-02T00:00:00Z");
    await service.getHallOfFame("pdz");
    expect(matchupRepo.findByStages).toHaveBeenCalledTimes(2);
  });

  describe("a private season", () => {
    it("is hidden from a signed-out visitor and a stranger", async () => {
      const { service, tournament, matchupRepo } = build();
      tournament.visibility = "private";

      const signedOut = await service.getHallOfFame("pdz");
      const stranger = await service.getHallOfFame("pdz", "auth0|stranger");

      expect(matchupRepo.findByStages).not.toHaveBeenCalled();
      expect(signedOut.seasons).toEqual([]);
      expect(signedOut.achievements.earned).toEqual([]);
      expect(stranger.seasons).toEqual([]);
    });

    it("is kept for a member", async () => {
      const { service, tournament, matchupRepo } = build();
      tournament.visibility = "private";

      await service.getHallOfFame("pdz", "auth0|member");

      expect(matchupRepo.findByStages).toHaveBeenCalled();
    });

    it("skips the audience filter for a league organizer", async () => {
      const { service, tournament, audience, matchupRepo } = build();
      tournament.visibility = "private";

      await service.getHallOfFame("pdz", "auth0|owner");

      expect(audience.visible).not.toHaveBeenCalled();
      expect(matchupRepo.findByStages).toHaveBeenCalled();
    });

    it("does not compute a hidden season", async () => {
      const { service, tournament, matchupRepo } = build();
      tournament.visibility = "private";

      await service.getHallOfFame("pdz", "auth0|stranger");

      expect(matchupRepo.findByStages).not.toHaveBeenCalled();
    });
  });

  it("recomputes when a trade is approved", async () => {
    const { service, matchupRepo, tournament } = build();

    await service.getHallOfFame("pdz");
    (tournament.trades as unknown[]).push({
      _id: new Types.ObjectId(),
      status: "APPROVED",
    });
    await service.getHallOfFame("pdz");

    expect(matchupRepo.findByStages).toHaveBeenCalledTimes(2);
  });
});
