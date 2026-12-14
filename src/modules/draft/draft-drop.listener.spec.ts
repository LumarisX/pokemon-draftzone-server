import { DraftDropListener } from "./draft-drop.listener";
import { DraftEngineService } from "./draft-engine.service";
import { DraftRepository } from "./draft.repository";

describe("DraftDropListener", () => {
  const tournament = { id: "tournament-1" };
  let draftRepo: jest.Mocked<DraftRepository>;
  let engine: jest.Mocked<DraftEngineService>;
  let listener: DraftDropListener;

  beforeEach(() => {
    draftRepo = {
      findTournament: jest.fn().mockResolvedValue(tournament),
      findPopulatedById: jest.fn(async (id: string) => ({ id })),
    } as unknown as jest.Mocked<DraftRepository>;
    engine = {
      reconcileTurn: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DraftEngineService>;
    listener = new DraftDropListener(draftRepo, engine);
  });

  it("re-checks the turn once in each pool a dropped team was in", async () => {
    await listener.moveTurnPastDroppedTeams({
      leagueSlug: "spring",
      tournamentSlug: "cup",
      poolIds: ["a", "b", "a"],
    });

    expect(draftRepo.findTournament).toHaveBeenCalledWith("spring", "cup");
    expect(engine.reconcileTurn).toHaveBeenCalledTimes(2);
    expect(engine.reconcileTurn).toHaveBeenCalledWith(tournament, { id: "a" });
    expect(engine.reconcileTurn).toHaveBeenCalledWith(tournament, { id: "b" });
  });

  it("does nothing for teams outside any pool", async () => {
    await listener.moveTurnPastDroppedTeams({
      leagueSlug: "spring",
      tournamentSlug: "cup",
      poolIds: [],
    });

    expect(draftRepo.findTournament).not.toHaveBeenCalled();
  });

  it("never throws out of the event handler", async () => {
    draftRepo.findTournament.mockRejectedValue(new Error("no tier list"));

    await expect(
      listener.moveTurnPastDroppedTeams({
        leagueSlug: "spring",
        tournamentSlug: "cup",
        poolIds: ["a"],
      }),
    ).resolves.toBeUndefined();
  });
});
