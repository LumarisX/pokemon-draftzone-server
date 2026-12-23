import { Types } from "mongoose";
import { DraftRepository } from "./draft.repository";

describe("DraftRepository.draftPositions", () => {
  const [first, second, third] = ["a", "b", "c"].map(() => ({
    _id: new Types.ObjectId(),
  }));

  function pool(overrides: Record<string, unknown> = {}) {
    return {
      _id: new Types.ObjectId(),
      status: "COMPLETED",
      sequentialTurns: true,
      useRandomSeeding: false,
      teamOrder: [third._id, first._id, second._id],
      ...overrides,
    };
  }

  function build(pools: ReturnType<typeof pool>[]) {
    const find = jest.fn().mockReturnValue({ exec: async () => pools });
    const repo = new DraftRepository(
      { find } as never,
      { findAllByDraft: async () => [first, second, third] } as never,
      {} as never,
      {} as never,
    );
    return { repo, find };
  }

  const tournament = {
    id: "t1",
    diffMode: "pokemon",
    standingsRules: { tiebreakers: ["laterDraftPosition"] },
  } as never;

  it("numbers each pool's teams in their draft order", async () => {
    const done = pool();
    const { repo } = build([done]);

    const positions = await repo.draftPositions(tournament);

    expect(
      [third, first, second].map((team) => positions.get(team._id.toString())),
    ).toEqual(
      [1, 2, 3].map((position) => ({ pool: done._id.toString(), position })),
    );
  });

  it("leaves out pools with no turn order or no draft yet", async () => {
    const { repo } = build([
      pool({ sequentialTurns: false }),
      pool({ status: "PRE_DRAFT" }),
    ]);

    expect((await repo.draftPositions(tournament)).size).toBe(0);
  });

  it("reads nothing when the tiebreaker is not in use", async () => {
    const { repo, find } = build([pool()]);

    await repo.draftPositions({ id: "t1", diffMode: "pokemon" } as never);

    expect(find).not.toHaveBeenCalled();
  });
});
