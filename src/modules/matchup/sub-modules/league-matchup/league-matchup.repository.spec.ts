import { Types } from "mongoose";
import { LeagueMatchupRepository } from "./league-matchup.repository";

function repositoryReturning(stored: object[]) {
  const chain: Record<string, jest.Mock> = {};
  for (const step of ["select", "sort", "batchSize", "populate", "lean"])
    chain[step] = jest.fn(() => chain);
  chain["exec"] = jest.fn().mockResolvedValue(stored);
  return new LeagueMatchupRepository({ find: () => chain } as never);
}

describe("LeagueMatchupRepository plain reads", () => {
  const stage = new Types.ObjectId();

  it("gives each side's Pokémon as a Map with only the known stats", async () => {
    const repo = repositoryReturning([
      {
        _id: new Types.ObjectId(),
        results: [
          {
            winner: "side1",
            side1: {
              score: 2,
              pokemon: {
                pikachu: { status: "survived", kills: { direct: 2 }, old: 1 },
              },
            },
            side2: { score: 0 },
          },
        ],
      },
    ]);

    const [matchup] = await repo.findByStages([stage]);

    expect(matchup.results[0].side1.pokemon).toEqual(
      new Map([["pikachu", { status: "survived", kills: { direct: 2 } }]]),
    );
    expect(matchup.results[0].side1.score).toBe(2);
    expect(matchup.results[0].side2.pokemon).toEqual(new Map());
  });

  it("treats missing results as none", async () => {
    const repo = repositoryReturning([{ _id: new Types.ObjectId() }]);

    const [matchup] = await repo.findByRoundsAcrossStages([stage], [stage]);

    expect(matchup.results).toEqual([]);
  });
});
