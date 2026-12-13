import { MatchResultEntity } from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import {
  copyMatchResult,
  keepUnchangedKos,
  koOutsideGame,
  withKoCounts,
} from "./match-results";

function result(kos?: MatchResultEntity["kos"]): MatchResultEntity {
  return {
    winner: "side1",
    side1: {
      score: 1,
      pokemon: new Map([
        ["garchomp", { status: "survived", kills: { direct: 5 } }],
        ["toxapex", { status: "fainted" }],
      ]),
    },
    side2: {
      score: 0,
      pokemon: new Map([["gengar", { status: "fainted" }]]),
    },
    ...(kos ? { kos } : {}),
  };
}

const garchompKoGengar = {
  victim: { team: "side2" as const, pokemon: "gengar" },
  attacker: { team: "side1" as const, pokemon: "garchomp" },
  indirect: false,
};

describe("league match results", () => {
  it("derives every kill count from the KO list when one is sent", () => {
    const counted = withKoCounts(
      result([
        garchompKoGengar,
        {
          victim: { team: "side1", pokemon: "toxapex" },
          attacker: { team: "side1", pokemon: "garchomp" },
          indirect: false,
        },
      ]),
    );

    expect(counted.side1.pokemon.get("garchomp")?.kills).toEqual({
      direct: 1,
      indirect: 0,
      teammate: 1,
    });
    expect(counted.side2.pokemon.get("gengar")?.kills).toEqual({
      direct: 0,
      indirect: 0,
      teammate: 0,
    });
  });

  it("leaves typed kill counts alone without a KO list", () => {
    expect(withKoCounts(result()).side1.pokemon.get("garchomp")?.kills).toEqual(
      { direct: 5 },
    );
  });

  it("finds a KO that names a Pokémon outside the game", () => {
    expect(koOutsideGame(result([garchompKoGengar]))).toBeNull();
    expect(
      koOutsideGame(
        result([
          {
            victim: { team: "side2", pokemon: "snorlax" },
            indirect: false,
          },
        ]),
      ),
    ).toEqual({ team: "side2", pokemon: "snorlax" });
  });

  it("keeps saved KOs when a save without them leaves the stats unchanged", () => {
    const saved = withKoCounts(result([garchompKoGengar]));
    const resent = copyMatchResult(saved);
    delete resent.kos;

    expect(keepUnchangedKos([resent], [saved])[0].kos).toEqual([
      garchompKoGengar,
    ]);

    resent.side1.pokemon.set("garchomp", {
      status: "survived",
      kills: { direct: 2, indirect: 0, teammate: 0 },
    });
    expect(keepUnchangedKos([resent], [saved])[0].kos).toBeUndefined();
  });

  it("copies the KO list when a result is copied", () => {
    expect(copyMatchResult(result([garchompKoGengar])).kos).toEqual([
      garchompKoGengar,
    ]);
    expect(copyMatchResult(result())).not.toHaveProperty("kos");
  });
});
