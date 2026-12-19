import {
  ClientTierInput,
  Tier,
  TierList,
  TierListPokemon,
  TierListPokemonAddon,
  upstreamOf,
} from "./tier-list.domain";
import { tierId } from "./tier-list.test-ids";

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: { kind: "user", sub: overrides.createdBy ?? "auth0|owner" },
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

describe("TierList.ownerAccess", () => {
  it("lets anyone view a public list but not edit it", () => {
    const tierList = buildTierList();
    expect(tierList.ownerAccess(undefined)).toBe("view");
    expect(tierList.ownerAccess("auth0|stranger")).toBe("view");
  });

  it("treats the creator as owner when no owner is stored", () => {
    const tierList = buildTierList({ createdBy: "auth0|owner" });
    expect(tierList.owner).toEqual({ kind: "user", sub: "auth0|owner" });
    expect(tierList.ownerAccess("auth0|owner")).toBe("manage");
  });

  it("follows the stored owner over the creator", () => {
    const tierList = buildTierList({
      visibility: "private",
      createdBy: "auth0|maker",
      owner: { kind: "user", sub: "auth0|owner" },
    });
    expect(tierList.ownerAccess("auth0|owner")).toBe("manage");
    expect(tierList.ownerAccess("auth0|maker")).toBe("none");
  });

  it("hides a private list from strangers", () => {
    const tierList = buildTierList({ visibility: "private" });
    expect(tierList.ownerAccess(undefined)).toBe("none");
    expect(tierList.ownerAccess("auth0|stranger")).toBe("none");
  });

  it("lets anyone with the link view an unlisted list", () => {
    const tierList = buildTierList({ visibility: "unlisted" });
    expect(tierList.ownerAccess("auth0|stranger")).toBe("view");
  });

  it("gives any league organizer manage access to a league's list", () => {
    const tierList = buildTierList({
      visibility: "private",
      owner: { kind: "league", leagueId: "league-1" },
    });
    expect(tierList.ownerAccess("auth0|organizer", "organizer")).toBe("manage");
    expect(tierList.ownerAccess("auth0|leagueowner", "owner")).toBe("manage");
  });

  it("gives a league list's creator no special access once they leave the league", () => {
    const tierList = buildTierList({
      visibility: "private",
      createdBy: "auth0|owner",
      owner: { kind: "league", leagueId: "league-1" },
    });
    expect(tierList.ownerAccess("auth0|owner")).toBe("none");
  });
});

describe("upstreamOf", () => {
  it("points a preset's copies at the preset itself", () => {
    expect(upstreamOf({ id: "a", version: 4 })).toEqual({ id: "a", version: 4 });
  });

  it("points a copy of a tournament copy at that copy's own source", () => {
    expect(
      upstreamOf({
        id: "copy",
        version: 9,
        tournamentId: "t",
        copiedFrom: "preset",
        copiedFromVersion: 2,
      }),
    ).toEqual({ id: "preset", version: 2 });
  });

  it("falls back to the tournament copy when it has no source", () => {
    expect(upstreamOf({ id: "copy", version: 9, tournamentId: "t" })).toEqual({
      id: "copy",
      version: 9,
    });
  });
});

describe("TierList.getTierByName", () => {
  it("returns the matching tier", () => {
    const tier = new Tier({ id: tierId("S"), name: "S", cost: 30 });
    const tierList = buildTierList({ tiers: [tier] });

    expect(tierList.getTierById(tierId("S"))).toBe(tier);
  });

  it("returns undefined when no tier matches", () => {
    const tierList = buildTierList({ tiers: [] });

    expect(tierList.getTierById(tierId("S"))).toBeUndefined();
  });
});

describe("TierList.getPokemonIds", () => {
  it("returns the ids of every tracked Pokemon", () => {
    const pokemon = new Map([
      ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
    ]);
    const tierList = buildTierList({ pokemon });

    expect(tierList.getPokemonIds()).toEqual(["pikachu", "charizard"]);
  });
});

describe("TierList.getPokemonCost", () => {
  function tierListWithPikachu(pokemonOverrides: Partial<ConstructorParameters<typeof TierListPokemon>[0]> = {}) {
    return buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
      pokemon: new Map([
        [
          "pikachu",
          new TierListPokemon({
            name: "Pikachu",
            tierId: tierId("S"),
            ...pokemonOverrides,
          }),
        ],
      ]),
    });
  }

  it("returns undefined for an untracked Pokemon", () => {
    const tierList = tierListWithPikachu();

    expect(tierList.getPokemonCost("notarealpokemon")).toBeUndefined();
  });

  it("returns the Pokemon's tier cost when no addon is requested", () => {
    const tierList = tierListWithPikachu();

    expect(tierList.getPokemonCost("pikachu")).toBe(30);
  });

  it("falls back to the tier cost when the Pokemon has no addons", () => {
    const tierList = tierListWithPikachu();

    expect(tierList.getPokemonCost("pikachu", ["Light Ball"])).toBe(30);
  });

  it("falls back to the tier cost when the requested addon name doesn't match any addon", () => {
    const tierList = tierListWithPikachu({
      addons: [new TierListPokemonAddon({ name: "Light Ball", cost: 5 })],
    });

    expect(tierList.getPokemonCost("pikachu", ["Some Other Addon"])).toBe(30);
  });

  it("returns the matching addon's cost when its name is first in addonNames", () => {
    const tierList = tierListWithPikachu({
      addons: [new TierListPokemonAddon({ name: "Light Ball", cost: 5 })],
    });

    expect(tierList.getPokemonCost("pikachu", ["Light Ball"])).toBe(5);
  });

  it("only ever checks the first entry of addonNames", () => {
    const tierList = tierListWithPikachu({
      addons: [new TierListPokemonAddon({ name: "Light Ball", cost: 5 })],
    });

    expect(tierList.getPokemonCost("pikachu", ["Some Other Addon", "Light Ball"])).toBe(30);
  });

  it("returns undefined when the Pokemon's tier no longer exists", () => {
    const tierList = buildTierList({
      tiers: [],
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ]),
    });

    expect(tierList.getPokemonCost("pikachu")).toBeUndefined();
  });
});

describe("TierList.applyTierUpdate", () => {
  function buildClientTier(
    name: string,
    cost: number,
    pokemon: ClientTierInput["pokemon"] = [],
  ): ClientTierInput {
    return { id: tierId(name), name, cost, pokemon };
  }

  it("keeps every submitted tier, whatever it is named", () => {
    const tierList = buildTierList({ tiers: [] });

    tierList.applyTierUpdate([buildClientTier("S", 30), buildClientTier("Banned", 0)]);

    expect(tierList.tiers.map((t) => t.name)).toEqual(["S", "Banned"]);
  });

  it("preserves an existing tier's color and sets a new tier's color to undefined", () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30, color: "#ff0000" })],
    });

    tierList.applyTierUpdate([
      buildClientTier("S", 35),
      buildClientTier("A", 20),
    ]);

    expect(
      tierList.tiers.map((t) => ({
        name: t.name,
        cost: t.cost,
        color: t.color,
      })),
    ).toEqual([
      { name: "S", cost: 35, color: "#ff0000" },
      { name: "A", cost: 20, color: undefined },
    ]);
  });

  it("assigns submitted Pokemon to their submitted tier, carrying over existing addons", () => {
    const addon = new TierListPokemonAddon({ name: "Light Ball", cost: 5 });
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S"), addons: [addon] })],
      ]),
    });

    tierList.applyTierUpdate([
      buildClientTier("S", 30, [{ id: "pikachu", name: "Pikachu", notes: "great pick" }]),
    ]);

    expect(tierList.pokemon.get("pikachu")).toEqual(
      new TierListPokemon({
        name: "Pikachu",
        tierId: tierId("S"),
        notes: "great pick",
        addons: [addon],
        banned: undefined,
      }),
    );
  });

  it("drops any previously-tracked Pokemon that isn't present in the new submission at all", () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ]),
    });

    tierList.applyTierUpdate([buildClientTier("S", 30, [])]);

    expect(tierList.pokemon.size).toBe(0);
  });

  it("bans an ability on one Pokemon without touching the others that have it", () => {
    const tierList = buildTierList({ tiers: [] });

    tierList.applyTierUpdate([
      buildClientTier("S", 30, [
        { id: "pikachu", name: "Pikachu", bannedAbilities: ["Static"] },
        { id: "raichu", name: "Raichu" },
      ]),
    ]);

    expect(tierList.banned.abilities).toEqual([]);
    expect(tierList.bannedAbilitiesFor("pikachu")).toEqual(["Static"]);
    expect(tierList.bannedAbilitiesFor("raichu")).toEqual([]);
  });

  it("sets list-wide bans and drops a Pokemon's own copy of them", () => {
    const tierList = buildTierList({ tiers: [] });

    tierList.applyTierUpdate(
      [
        buildClientTier("S", 30, [
          { id: "pikachu", name: "Pikachu", bannedAbilities: ["Static", "Lightning Rod"] },
        ]),
      ],
      [],
      { moves: ["Baton Pass", "Baton Pass"], abilities: ["Static"] },
    );

    expect(tierList.banned).toEqual({ moves: ["Baton Pass"], abilities: ["Static"] });
    expect(tierList.pokemon.get("pikachu")?.bannedAbilities).toEqual(["Lightning Rod"]);
    expect(tierList.bannedAbilitiesFor("pikachu")).toEqual(["Static", "Lightning Rod"]);
  });

  it("clears list-wide bans when an empty list is sent", () => {
    const tierList = buildTierList({
      tiers: [],
      banned: { moves: ["Explosion"], abilities: ["Moody"] },
    });

    tierList.applyTierUpdate([], [], { moves: [], abilities: [] });

    expect(tierList.banned).toEqual({ moves: [], abilities: [] });
  });

  it("keeps list-wide bans when none are sent", () => {
    const tierList = buildTierList({
      tiers: [],
      banned: { moves: ["Explosion"], abilities: ["Moody"] },
    });

    tierList.applyTierUpdate([buildClientTier("S", 30, [])]);

    expect(tierList.banned).toEqual({ moves: ["Explosion"], abilities: ["Moody"] });
  });

  describe("the banned list", () => {
    it("stores a banned Pokemon with no tier when it never had one", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate([], [{ id: "pikachu", name: "Pikachu", notes: "too good" }]);

      expect(tierList.pokemon.get("pikachu")).toEqual(
        new TierListPokemon({
          name: "Pikachu",
          tierId: undefined,
          banned: true,
          notes: "too good",
          addons: undefined,
        }),
      );
    });

    it("keeps a banned Pokemon's last tier while that tier still exists", () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
      });

      tierList.applyTierUpdate(
        [buildClientTier("S", 30)],
        [{ id: "pikachu", name: "Pikachu" }],
      );

      expect(tierList.pokemon.get("pikachu")?.tierId).toBe(tierId("S"));
      expect(tierList.pokemon.get("pikachu")?.banned).toBe(true);
    });

    it("drops a banned Pokemon's last tier once that tier is removed", () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
      });

      tierList.applyTierUpdate([], [{ id: "pikachu", name: "Pikachu" }]);

      expect(tierList.pokemon.get("pikachu")?.tierId).toBeUndefined();
      expect(tierList.pokemon.get("pikachu")?.banned).toBe(true);
    });

    it("wins over a tier that lists the same Pokemon", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate(
        [buildClientTier("S", 30, [{ id: "pikachu", name: "Pikachu" }])],
        [{ id: "pikachu", name: "Pikachu" }],
      );

      expect(tierList.pokemon.get("pikachu")?.banned).toBe(true);
    });

    it("keeps a banned Pokemon's own ability bans", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate(
        [],
        [{ id: "pikachu", name: "Pikachu", bannedAbilities: ["Lightning Rod"] }],
      );

      expect(tierList.bannedAbilitiesFor("pikachu")).toEqual(["Lightning Rod"]);
    });

    it("bans nothing when no banned list is sent", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate([buildClientTier("S", 30, [{ id: "pikachu", name: "Pikachu" }])]);

      expect(tierList.pokemon.get("pikachu")?.banned).toBeUndefined();
    });
  });

  describe("default formes", () => {
    it("gives a newly placed Pokémon its default formes", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate([
        buildClientTier("S", 30, [
          { id: "terapagos", name: "Terapagos" },
          { id: "charizardmegax", name: "Charizard-Mega-X" },
          { id: "charizard", name: "Charizard" },
        ]),
      ]);

      expect(tierList.pokemon.get("terapagos")?.formes).toEqual([
        "terapagosterastal",
        "terapagosstellar",
      ]);
      expect(tierList.pokemon.get("charizardmegax")?.formes).toEqual(["charizard"]);
      expect(tierList.pokemon.get("charizard")?.formes).toBeUndefined();
    });

    it("leaves out a default forme the list places on its own", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate(
        [buildClientTier("S", 30, [{ id: "terapagos", name: "Terapagos" }])],
        [{ id: "terapagosstellar", name: "Terapagos-Stellar" }],
      );

      expect(tierList.pokemon.get("terapagos")?.formes).toEqual(["terapagosterastal"]);
    });

    it("keeps an empty list the organizer chose", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate([
        buildClientTier("S", 30, [{ id: "terapagos", name: "Terapagos", formes: [] }]),
      ]);

      expect(tierList.pokemon.get("terapagos")?.formes).toBeUndefined();
    });

    it("does not add defaults to a Pokémon that was already placed", () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["terapagos", new TierListPokemon({ name: "Terapagos", tierId: tierId("S") })],
        ]),
      });

      tierList.applyTierUpdate([
        buildClientTier("S", 30, [{ id: "terapagos", name: "Terapagos" }]),
      ]);

      expect(tierList.pokemon.get("terapagos")?.formes).toBeUndefined();
    });
  });

  describe("isDraftable", () => {
    it.each([
      ["in a tier", "pikachu", true],
      ["in a tier the owner named Banned", "kyogre", true],
      ["flagged banned", "raichu", false],
      ["pointing at a tier that no longer exists", "mew", false],
      ["with no tier", "zacian", false],
      ["not on the list", "missingno", false],
    ])("is %s → %s", (_label, pokemonId, expected) => {
      const tierList = buildTierList({
        tiers: [
          new Tier({ id: tierId("S"), name: "S", cost: 30 }),
          new Tier({ id: tierId("Banned"), name: "Banned", cost: 5 }),
        ],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
          ["kyogre", new TierListPokemon({ name: "Kyogre", tierId: tierId("Banned") })],
          ["raichu", new TierListPokemon({ name: "Raichu", tierId: tierId("S"), banned: true })],
          ["mew", new TierListPokemon({ name: "Mew", tierId: tierId("gone") })],
          ["zacian", new TierListPokemon({ name: "Zacian" })],
        ]),
      });

      expect(tierList.isDraftable(pokemonId)).toBe(expected);
    });
  });

  describe("legal formes", () => {
    it("stores the formes submitted for a tiered pokemon", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate([
        buildClientTier("S", 30, [
          {
            id: "charizard",
            name: "Charizard",
            formes: ["charizardmegax", "charizardmegay"],
          },
        ]),
      ]);

      expect(tierList.pokemon.get("charizard")?.formes).toEqual([
        "charizardmegax",
        "charizardmegay",
      ]);
    });

    it("clears stored formes when the client submits none", () => {
      const tierList = buildTierList({
        tiers: [],
        pokemon: new Map([
          [
            "charizard",
            new TierListPokemon({
              name: "Charizard",
              tierId: tierId("S"),
              formes: ["charizardmegax"],
            }),
          ],
        ]),
      });

      tierList.applyTierUpdate([
        buildClientTier("S", 30, [{ id: "charizard", name: "Charizard", formes: [] }]),
      ]);

      expect(tierList.pokemon.get("charizard")?.formes).toBeUndefined();
    });

    it("keeps formes on a banned pokemon", () => {
      const tierList = buildTierList({ tiers: [] });

      tierList.applyTierUpdate(
        [],
        [{ id: "charizard", name: "Charizard", formes: ["charizardmegax"] }],
      );

      expect(tierList.pokemon.get("charizard")?.formes).toEqual(["charizardmegax"]);
    });
  });
});
