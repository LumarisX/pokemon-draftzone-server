import {
  Tier,
  TierList,
  TierListPokemon,
} from "@modules/tier-list/tier-list.domain";
import { pokemonTierLookup } from "./roster-row";

function tierList(): TierList {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: { kind: "user", sub: "auth0|owner" },
    pokemon: new Map([
      ["garchomp", new TierListPokemon({ name: "Garchomp", tierId: "s" })],
      [
        "mawile",
        new TierListPokemon({
          name: "Mawile",
          tierId: "a",
          formes: ["mawilemega"],
        }),
      ],
      ["kangaskhanmega", new TierListPokemon({ name: "Kangaskhan-Mega", tierId: "s" })],
      [
        "kangaskhan",
        new TierListPokemon({
          name: "Kangaskhan",
          tierId: "a",
          formes: ["kangaskhanmega"],
        }),
      ],
    ]),
    tiers: [
      new Tier({ id: "s", name: "S", cost: 0 }),
      new Tier({ id: "a", name: "A", cost: 0 }),
    ],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
  });
}

describe("pokemonTierLookup", () => {
  const tierOf = pokemonTierLookup(tierList());

  it("names the tier and its place in the list", () => {
    expect(tierOf("garchomp")).toEqual({ tier: "S", tierRank: 0 });
    expect(tierOf("mawile")).toEqual({ tier: "A", tierRank: 1 });
  });

  it("finds a battle forme through its base entry", () => {
    expect(tierOf("mawilemega")).toEqual({ tier: "A", tierRank: 1 });
  });

  it("prefers a forme's own entry when it has one", () => {
    expect(tierOf("kangaskhanmega")).toEqual({ tier: "S", tierRank: 0 });
  });

  it("leaves a Pokémon off the list untiered", () => {
    expect(tierOf("pikachu")).toBeUndefined();
  });
});
