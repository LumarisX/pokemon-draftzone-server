import {
  DraftCount,
  Tier,
  TierList,
  TierListPokemon,
  TierListPokemonAddon,
} from "@modules/tier-list/tier-list.domain";
import { tierId } from "../../tier-list/tier-list.test-ids";
import { Types } from "mongoose";
import {
  areAddonsValid,
  canBeDrafted,
  canBeDraftedWithReason,
  createPokemonTierMap,
  getPickCost,
  getTeamPoints,
  isDraftComplete,
  isTeamDoneDrafting,
  newTeamProblem,
  planAfterPick,
  stuckTeams,
  teamDraftState,
} from "./tier-cost";

function tieredList(tiers: { name: string; cost: number; count: number }[]) {
  const pokemon = new Map<string, TierListPokemon>();
  for (const tier of tiers)
    for (let i = 0; i < tier.count; i++)
      pokemon.set(
        `${tier.name.toLowerCase()}${i}`,
        new TierListPokemon({ name: `${tier.name}${i}`, tierId: tierId(tier.name) }),
      );
  return buildTierList({
    pokemon,
    tiers: tiers.map((tier) => new Tier({ id: tierId(tier.name), name: tier.name, cost: tier.cost })),
  });
}

function picks(...ids: string[]) {
  return ids.map((id) => ({ pokemon: { id } }));
}

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map([
      ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      [
        "charizard",
        new TierListPokemon({
          name: "Charizard",
          tierId: tierId("A"),
          addons: [new TierListPokemonAddon({ name: "Tera Captain", cost: 2 })],
        }),
      ],
    ]),
    tiers: [new Tier({ id: tierId("S"), name: "S", cost: 10 }), new Tier({ id: tierId("A"), name: "A", cost: 5 })],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

function buildTournament(
  tierList: TierList,
  overrides: Record<string, unknown> = {},
) {
  return {
    tierList,
    draftCount: new DraftCount({ min: 1, max: 6 }),
    pointTotal: undefined,
    tierRequirements: [],
    ...overrides,
  } as any;
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    pickLog: [],
    ...overrides,
  } as any;
}

function buildDraft(overrides: Record<string, unknown> = {}) {
  return {
    counter: 0,
    teams: [],
    ...overrides,
  } as any;
}

describe("createPokemonTierMap", () => {
  it("maps each tracked Pokemon to its tier name", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);

    const map = createPokemonTierMap(tournament);

    expect(map.get("pikachu")).toBe("S");
    expect(map.get("charizard")).toBe("A");
  });
});

describe("getPickCost", () => {
  it("returns the tier's cost when no addons are selected", () => {
    const tierList = buildTierList();

    expect(getPickCost(tierList, { pokemonId: "pikachu" })).toBe(10);
  });

  it("returns 0 for a Pokemon the tier list doesn't track", () => {
    const tierList = buildTierList();

    expect(getPickCost(tierList, { pokemonId: "mew" })).toBe(0);
  });

  it("returns 0 when the Pokemon's tier name doesn't match any real tier", () => {
    const tierList = buildTierList({
      pokemon: new Map([["pikachu", new TierListPokemon({ name: "Pikachu", tierId: undefined })]]),
    });

    expect(getPickCost(tierList, { pokemonId: "pikachu" })).toBe(0);
  });

  describe("with addons selected", () => {
    it("adds the addon's cost on top of the base tier cost", () => {
      const tierList = buildTierList();

      const cost = getPickCost(tierList, {
        pokemonId: "charizard",
        addons: ["Tera Captain"],
      });

      expect(cost).toBe(7);
    });

    it("falls back to just the base cost if the selected addon doesn't actually exist for that Pokemon", () => {
      const tierList = buildTierList();

      const cost = getPickCost(tierList, {
        pokemonId: "charizard",
        addons: ["Nonexistent Addon"],
      });

      expect(cost).toBe(5);
    });
  });
});

describe("areAddonsValid", () => {
  it("is valid when no addons are selected", () => {
    const tierList = buildTierList();

    expect(areAddonsValid(tierList, { pokemonId: "pikachu" } as any)).toBe(true);
  });

  it("is invalid when the Pokemon supports no addons at all", () => {
    const tierList = buildTierList();

    expect(
      areAddonsValid(tierList, { pokemonId: "pikachu", addons: ["Tera Captain"] } as any),
    ).toBe(false);
  });

  it("is invalid when an addon name doesn't match any of the Pokemon's real addons", () => {
    const tierList = buildTierList();

    expect(
      areAddonsValid(tierList, { pokemonId: "charizard", addons: ["Fake Addon"] } as any),
    ).toBe(false);
  });

  it("is invalid when the same addon is selected more than once", () => {
    const tierList = buildTierList();

    expect(
      areAddonsValid(tierList, {
        pokemonId: "charizard",
        addons: ["Tera Captain", "Tera Captain"],
      } as any),
    ).toBe(false);
  });

  it("is valid when every selected addon is real and unique", () => {
    const tierList = buildTierList();

    expect(
      areAddonsValid(tierList, { pokemonId: "charizard", addons: ["Tera Captain"] } as any),
    ).toBe(true);
  });
});

describe("getTeamPoints", () => {
  it("sums the pick cost across the team's full pick log", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const team = buildTeam({
      pickLog: [
        { pokemon: { id: "pikachu" } },
        { pokemon: { id: "charizard" } },
      ],
    });

    await expect(getTeamPoints(tournament, team)).resolves.toBe(15);
  });

  it("returns 0 for a team with no picks", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const team = buildTeam();

    await expect(getTeamPoints(tournament, team)).resolves.toBe(0);
  });
});

describe("planAfterPick", () => {
  it("has no budget to check when the tournament has no pointTotal", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 80, count: 3 }]), {
      draftCount: new DraftCount({ min: 2, max: 2 }),
    });

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "s0" })).toEqual({
      feasible: true,
    });
  });

  it("treats a pointTotal of 0 as a real budget", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 5, count: 2 }]), {
      pointTotal: 0,
    });

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "s0" })).toEqual({
      feasible: false,
      reason: "That would put the team over its 0 points",
    });
  });

  it("ignores the budget when it is not enforced", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 5, count: 2 }]), {
      pointTotal: 0,
      enforceBudget: false,
    });

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "s0" })).toEqual({
      feasible: true,
    });
    expect(newTeamProblem(tournament)).toBeNull();
  });

  it("ignores tier limits when they are not enforced, but keeps the budget", () => {
    const tournament = buildTournament(
      tieredList([
        { name: "S", cost: 5, count: 3 },
        { name: "A", cost: 1, count: 1 },
      ]),
      {
        draftCount: new DraftCount({ min: 1, max: 2 }),
        pointTotal: 10,
        enforceTierLimits: false,
        tierRequirements: [
          { tierId: tierId("S"), required: 0, max: 1 },
          { tierId: tierId("A"), required: 1 },
        ],
      },
    );
    const team = buildTeam({ pickLog: picks("s0") });

    expect(planAfterPick(tournament, buildDraft(), team, { pokemonId: "s1" })).toEqual({
      feasible: true,
    });
    expect(
      planAfterPick({ ...tournament, pointTotal: 9 }, buildDraft(), team, { pokemonId: "s1" })
        .feasible,
    ).toBe(false);
  });

  it("treats a tier with no cost as free, even with a budget", () => {
    const tournament = buildTournament(
      buildTierList({
        tiers: [
          new Tier({ id: tierId("S"), name: "S" }),
          new Tier({ id: tierId("A"), name: "A", cost: 5 }),
        ],
      }),
      { pointTotal: 0 },
    );

    expect(
      planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "pikachu" }),
    ).toEqual({ feasible: true });
    expect(tournament.tierList.getPokemonCost("pikachu")).toBe(0);
  });

  it("fills an all-free roster of exactly 11 with tier minimums", () => {
    const tournament = buildTournament(
      tieredList([
        { name: "A", cost: 0, count: 4 },
        { name: "B", cost: 0, count: 4 },
        { name: "C", cost: 0, count: 4 },
      ]),
      {
        pointTotal: 0,
        draftCount: new DraftCount({ min: 11, max: 11 }),
        tierRequirements: [
          { tierId: tierId("A"), required: 4 },
          { tierId: tierId("B"), required: 4 },
          { tierId: tierId("C"), required: 3 },
        ],
      },
    );

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "c0" })).toEqual({ feasible: true });
    expect(
      planAfterPick(
        tournament,
        buildDraft(),
        buildTeam({ pickLog: picks("c0", "c1", "c2") }),
        { pokemonId: "c3" },
      ),
    ).toEqual({
      feasible: false,
      reason: "Not enough roster spots are left for the tier requirements",
    });
  });

  it("refuses a pick that leaves too few points for the cheapest Pokémon left", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 80, count: 3 }]), {
      pointTotal: 100,
      draftCount: new DraftCount({ min: 2, max: 2 }),
    });

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "s0" })).toEqual({
      feasible: false,
      reason: "That leaves 20 points for 1 more pick, but the cheapest 1 left cost 80",
    });
  });

  it("counts only Pokémon nobody has taken yet", () => {
    const list = tieredList([
      { name: "S", cost: 80, count: 2 },
      { name: "D", cost: 10, count: 1 },
    ]);
    const tournament = buildTournament(list, {
      pointTotal: 100,
      draftCount: new DraftCount({ min: 2, max: 2 }),
    });
    const team = buildTeam();
    const rival = buildTeam({ pickLog: picks("d0") });

    expect(planAfterPick(tournament, buildDraft({ teams: [team] }), team, { pokemonId: "s0" }).feasible).toBe(true);
    expect(
      planAfterPick(tournament, buildDraft({ teams: [team, rival] }), team, { pokemonId: "s0" }).feasible,
    ).toBe(false);
  });

  it("keeps enough points for the tiers a team still owes", () => {
    const tournament = buildTournament(
      tieredList([
        { name: "S", cost: 20, count: 2 },
        { name: "A", cost: 15, count: 3 },
        { name: "E", cost: 1, count: 3 },
      ]),
      {
        pointTotal: 40,
        draftCount: new DraftCount({ min: 3, max: 3 }),
        tierRequirements: [{ tierId: tierId("A"), required: 2 }],
      },
    );

    expect(planAfterPick(tournament, buildDraft(), buildTeam(), { pokemonId: "s0" })).toEqual({
      feasible: false,
      reason: "That leaves 20 points for 2 more picks, but the cheapest 2 left cost 30",
    });
  });

  it("enforces a tier maximum", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 1, count: 3 }]), {
      draftCount: new DraftCount({ min: 1, max: 3 }),
      tierRequirements: [{ tierId: tierId("S"), required: 0, max: 1 }],
    });

    expect(
      planAfterPick(tournament, buildDraft(), buildTeam({ pickLog: picks("s0") }), { pokemonId: "s1" }),
    ).toEqual({ feasible: false, reason: "Only 1 S Pokémon is allowed" });
  });

  it("lets points from a negative tier pay for a pick while they are still on the board", () => {
    const list = tieredList([
      { name: "S", cost: 30, count: 1 },
      { name: "E", cost: -10, count: 2 },
    ]);
    const tournament = buildTournament(list, {
      pointTotal: 10,
      draftCount: new DraftCount({ min: 3, max: 3 }),
    });
    const team = buildTeam();
    const rival = buildTeam({ pickLog: picks("e0") });

    expect(planAfterPick(tournament, buildDraft({ teams: [team] }), team, { pokemonId: "s0" }).feasible).toBe(true);
    expect(
      planAfterPick(tournament, buildDraft({ teams: [team, rival] }), team, { pokemonId: "s0" }).feasible,
    ).toBe(false);
  });
});

describe("newTeamProblem", () => {
  it("is null when a new team can afford a legal roster", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 10, count: 8 }]), {
      pointTotal: 80,
      draftCount: new DraftCount({ min: 8, max: 8 }),
    });

    expect(newTeamProblem(tournament)).toBeNull();
  });

  it("says what a new team can't afford", () => {
    const tournament = buildTournament(tieredList([{ name: "S", cost: 15, count: 8 }]), {
      pointTotal: 100,
      draftCount: new DraftCount({ min: 8, max: 8 }),
    });

    expect(newTeamProblem(tournament)).toBe(
      "A new team has 100 points, but the cheapest legal roster costs 120",
    );
  });
});

describe("teamDraftState", () => {
  const list = () =>
    tieredList([
      { name: "S", cost: 80, count: 2 },
      { name: "D", cost: 10, count: 1 },
    ]);
  const rules = { pointTotal: 100, draftCount: new DraftCount({ min: 2, max: 3 }) };

  it("is picking while a legal pick exists", () => {
    const team = buildTeam({ pickLog: picks("s0") });

    expect(teamDraftState(buildTournament(list(), rules), buildDraft({ teams: [team] }), team)).toEqual({
      state: "picking",
    });
  });

  it("is stuck when the roster is short and nothing left fits", () => {
    const team = buildTeam({ pickLog: picks("s0") });
    const rival = buildTeam({ pickLog: picks("d0") });
    const draft = buildDraft({ teams: [team, rival] });
    const tournament = buildTournament(list(), rules);

    expect(teamDraftState(tournament, draft, team)).toEqual({
      state: "stuck",
      reason: "The team has 20 points for 1 more pick, but the cheapest 1 left cost 80",
    });
    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(false);
    expect(stuckTeams(tournament, draft).map((entry) => entry.team)).toEqual([team]);
  });

  it("is done once the roster is legal and nothing more fits", () => {
    const team = buildTeam({ pickLog: picks("s0", "d0") });

    expect(teamDraftState(buildTournament(list(), rules), buildDraft({ teams: [team] }), team)).toEqual({
      state: "done",
    });
  });
});

describe("canBeDrafted / canBeDraftedWithReason", () => {
  function setup() {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const draft = buildDraft({ teams: [] });
    const team = buildTeam();
    return { tierList, tournament, draft, team };
  }

  it("rejects an empty/whitespace pokemonId", async () => {
    const { tournament, draft, team } = setup();

    await expect(
      canBeDrafted(tournament, draft, team, { pokemonId: "   " } as any),
    ).resolves.toBe(false);
    await expect(
      canBeDraftedWithReason(tournament, draft, team, { pokemonId: "" } as any),
    ).resolves.toEqual({ canDraft: false, reason: "Invalid Pokemon ID" });
  });

  it("rejects an invalid addon selection", async () => {
    const { tournament, draft, team } = setup();
    const pick = { pokemonId: "pikachu", addons: ["Tera Captain"] } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(false);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: false,
      reason: "Invalid addon selection for this Pokemon",
    });
  });

  it("rejects a Pokemon another team has already drafted", async () => {
    const { tournament, team } = setup();
    const otherTeam = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
    const draft = buildDraft({ teams: [otherTeam] });
    const pick = { pokemonId: "pikachu" } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(false);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: false,
      reason: "Pokemon has already been drafted by another team",
    });
  });

  it("allows a Pokemon another team has drafted when duplicates are allowed", async () => {
    const { tournament, team } = setup();
    const otherTeam = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
    const draft = buildDraft({ teams: [otherTeam, team], allowDuplicates: true });
    const pick = { pokemonId: "pikachu" } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(true);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: true,
    });
  });

  it("rejects a Pokemon the team already has even when duplicates are allowed", async () => {
    const { tournament } = setup();
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
    const draft = buildDraft({ teams: [team], allowDuplicates: true });
    const pick = { pokemonId: "pikachu" } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(false);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: false,
      reason: "This team has already drafted this Pokemon",
    });
  });

  it("rejects a pick the team can't afford", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 5,
      draftCount: new DraftCount({ min: 1, max: 1 }),
    });
    const draft = buildDraft({ teams: [] });
    const team = buildTeam();
    const pick = { pokemonId: "pikachu" } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(false);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: false,
      reason: "That would put the team over its 5 points",
    });
  });

  it("allows a valid, affordable, undrafted, addon-free pick", async () => {
    const { tournament, draft, team } = setup();
    const pick = { pokemonId: "pikachu" } as any;

    await expect(canBeDrafted(tournament, draft, team, pick)).resolves.toBe(true);
    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: true,
    });
  });

  it("rejects a Pokemon that is not on the tier list", async () => {
    const { tournament, draft, team } = setup();
    const pick = { pokemonId: "mewtwo" } as any;

    await expect(canBeDraftedWithReason(tournament, draft, team, pick)).resolves.toEqual({
      canDraft: false,
      reason: "Pokemon is not on this tier list",
    });
  });

  describe("ignoreLimits", () => {
    it("allows a pick the team can't afford", async () => {
      const tierList = buildTierList();
      const tournament = buildTournament(tierList, {
        pointTotal: 5,
        draftCount: new DraftCount({ min: 1, max: 1 }),
      });
      const draft = buildDraft({ teams: [] });
      const team = buildTeam();
      const pick = { pokemonId: "pikachu" } as any;

      await expect(
        canBeDraftedWithReason(tournament, draft, team, pick, { ignoreLimits: true }),
      ).resolves.toEqual({ canDraft: true });
    });

    it("allows a pick that strands a tier requirement", async () => {
      const tierList = buildTierList({
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
          ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
          ["bulbasaur", new TierListPokemon({ name: "Bulbasaur", tierId: tierId("A") })],
        ]),
      });
      const tournament = buildTournament(tierList, {
        draftCount: new DraftCount({ min: 1, max: 2 }),
        tierRequirements: [{ tierId: tierId("S"), required: 1 }],
      });
      const draft = buildDraft({ teams: [] });
      const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });

      await expect(
        canBeDraftedWithReason(tournament, draft, team, { pokemonId: "bulbasaur" } as any, {
          ignoreLimits: true,
        }),
      ).resolves.toEqual({ canDraft: true });
    });

    it("still rejects a Pokemon another team already drafted", async () => {
      const { tournament, team } = setup();
      const otherTeam = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({ teams: [otherTeam] });

      await expect(
        canBeDraftedWithReason(tournament, draft, team, { pokemonId: "pikachu" } as any, {
          ignoreLimits: true,
        }),
      ).resolves.toEqual({
        canDraft: false,
        reason: "Pokemon has already been drafted by another team",
      });
    });

    it("still rejects an off-tier-list Pokemon", async () => {
      const { tournament, draft, team } = setup();

      await expect(
        canBeDraftedWithReason(tournament, draft, team, { pokemonId: "mewtwo" } as any, {
          ignoreLimits: true,
        }),
      ).resolves.toEqual({
        canDraft: false,
        reason: "Pokemon is not on this tier list",
      });
    });

  });

  describe("banned and untiered Pokemon", () => {
    it.each([
      ["flagged banned", "eternatus", "This Pokemon is banned"],
      ["flagged banned while still holding a tier", "arceus", "This Pokemon is banned"],
      ["with no tier", "zacian", "This Pokemon is not in a tier"],
    ])("rejects a Pokemon %s", async (_label, pokemonId, reason) => {
      const tournament = buildTournament(bannedTierList(), { pointTotal: 95 });

      await expect(
        canBeDraftedWithReason(tournament, buildDraft(), buildTeam(), { pokemonId } as any, {
          ignoreLimits: true,
        }),
      ).resolves.toEqual({ canDraft: false, reason });
      await expect(
        canBeDrafted(tournament, buildDraft(), buildTeam(), { pokemonId } as any),
      ).resolves.toBe(false);
    });

    it("treats a tier the owner named Banned as an ordinary tier", async () => {
      const tournament = buildTournament(bannedTierList(), { pointTotal: 95 });

      await expect(
        canBeDraftedWithReason(tournament, buildDraft(), buildTeam(), { pokemonId: "kyogre" } as any),
      ).resolves.toEqual({ canDraft: true });
    });
  });

  describe("free and negative tiers", () => {
    function pricedList() {
      return buildTierList({
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("A") })],
          ["raichu", new TierListPokemon({ name: "Raichu", tierId: tierId("A") })],
          ["mew", new TierListPokemon({ name: "Mew", tierId: tierId("S") })],
          ["magikarp", new TierListPokemon({ name: "Magikarp", tierId: tierId("E") })],
        ]),
        tiers: [
          new Tier({ id: tierId("S"), name: "S", cost: 20 }),
          new Tier({ id: tierId("A"), name: "A", cost: 0 }),
          new Tier({ id: tierId("E"), name: "E", cost: -10 }),
        ],
      });
    }

    it("lets a team fill an all-free roster up to its maximum", async () => {
      const tournament = buildTournament(pricedList(), {
        pointTotal: 0,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });

      await expect(
        canBeDraftedWithReason(tournament, buildDraft({ teams: [team] }), team, { pokemonId: "raichu" } as any),
      ).resolves.toEqual({ canDraft: true });

      const full = buildTeam({
        pickLog: [{ pokemon: { id: "pikachu" } }, { pokemon: { id: "raichu" } }],
      });
      expect(isTeamDoneDrafting(tournament, buildDraft({ teams: [full] }), full)).toBe(true);
    });

    it("counts a negative tier as points back", async () => {
      const tournament = buildTournament(pricedList(), {
        pointTotal: 10,
        draftCount: new DraftCount({ min: 2, max: 2 }),
      });
      const team = buildTeam({ pickLog: [{ pokemon: { id: "magikarp" } }] });

      await expect(getTeamPoints(tournament, team)).resolves.toBe(-10);
      await expect(
        canBeDraftedWithReason(tournament, buildDraft({ teams: [team] }), team, { pokemonId: "mew" } as any),
      ).resolves.toEqual({ canDraft: true });
    });
  });
});

function bannedTierList() {
  return buildTierList({
    pokemon: new Map([
      ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ["arceus", new TierListPokemon({ name: "Arceus", tierId: tierId("S"), banned: true })],
      ["eternatus", new TierListPokemon({ name: "Eternatus", banned: true })],
      ["zacian", new TierListPokemon({ name: "Zacian" })],
      ["kyogre", new TierListPokemon({ name: "Kyogre", tierId: tierId("Banned") })],
    ]),
    tiers: [
      new Tier({ id: tierId("Banned"), name: "Banned", cost: 5 }),
      new Tier({ id: tierId("S"), name: "S", cost: 10 }),
    ],
  });
}

describe("isTeamDoneDrafting", () => {
  it("is done once pickLog reaches draftCount.max", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, { draftCount: new DraftCount({ min: 1, max: 2 }) });
    const draft = buildDraft();
    const team = buildTeam({
      pickLog: [{ pokemon: { id: "pikachu" } }, { pokemon: { id: "charizard" } }],
    });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(true);
  });

  it("is done once the team's points reach the tournament's pointTotal", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 10,
      draftCount: new DraftCount({ min: 1, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(true);
  });

  it("is not done when under both the pick-count and point limits", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 100,
      draftCount: new DraftCount({ min: 1, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(false);
  });

  it("is done when fewer than 1 point remains, even if not exactly exhausted", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 10.5,
      draftCount: new DraftCount({ min: 1, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(true);
  });

  it("is not done after a 0-cost pick in an all-zero-cost tier list, even with pointTotal 0", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 0 }), new Tier({ id: tierId("A"), name: "A", cost: 0 })],
    });
    const tournament = buildTournament(tierList, {
      pointTotal: 0,
      draftCount: new DraftCount({ min: 11, max: 11 }),
    });
    const draft = buildDraft();
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(false);
  });

  it("is done when everything it could still afford has been taken", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 15,
      draftCount: new DraftCount({ min: 1, max: 6 }),
    });
    const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
    const rival = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });
    const draft = buildDraft({ teams: [team, rival] });

    expect(isTeamDoneDrafting(tournament, draft, team)).toBe(true);
    expect(
      isTeamDoneDrafting(tournament, { ...draft, allowDuplicates: true }, team),
    ).toBe(false);
  });

  it("is done once the team is dropped", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const team = buildTeam({ status: "dropped" });

    expect(isTeamDoneDrafting(tournament, buildDraft(), team)).toBe(true);
  });

  it("skips banned and untiered Pokémon when looking for a pick, leaving a short team stuck", () => {
    const tierList = buildTierList({
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S"), banned: true })],
        ["charizard", new TierListPokemon({ name: "Charizard" })],
      ]),
    });
    const tournament = buildTournament(tierList);

    expect(isTeamDoneDrafting(tournament, buildDraft(), buildTeam())).toBe(false);
    expect(teamDraftState(tournament, buildDraft(), buildTeam())).toEqual({
      state: "stuck",
      reason: "Not enough Pokémon are left to fill the roster",
    });
  });

  it("still finds a pick in a tier the owner named Banned", () => {
    const tournament = buildTournament(bannedTierList(), { pointTotal: 95 });
    const holder = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
    const team = buildTeam();

    expect(isTeamDoneDrafting(tournament, buildDraft({ teams: [holder, team] }), team)).toBe(false);
  });
});

describe("isDraftComplete", () => {
  it("is not complete when every turn has run but a team still owes picks", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, { draftCount: new DraftCount({ min: 1, max: 2 }) });
    const draft = buildDraft({ counter: 4, teams: [buildTeam(), buildTeam()], sequentialTurns: true });

    expect(isDraftComplete(tournament, draft)).toBe(false);
  });

  it("is not complete with no teams", () => {
    const tournament = buildTournament(buildTierList());

    expect(isDraftComplete(tournament, buildDraft())).toBe(false);
  });

  it("is complete when the teams left short can no longer afford anything", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, {
      pointTotal: 10,
      draftCount: new DraftCount({ min: 1, max: 2 }),
    });
    const teams = [
      buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] }),
      buildTeam({ status: "dropped" }),
    ];

    expect(isDraftComplete(tournament, buildDraft({ teams }))).toBe(true);
  });

  it("is complete when every team has reached draftCount.max, even if the counter lags", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, { draftCount: new DraftCount({ min: 1, max: 2 }) });
    const teams = [
      buildTeam({ pickLog: [{}, {}] }),
      buildTeam({ pickLog: [{}, {}] }),
    ];
    const draft = buildDraft({ counter: 0, teams });

    expect(isDraftComplete(tournament, draft)).toBe(true);
  });

  it("is not complete while any team is still under draftCount.max and the counter hasn't caught up", () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, { draftCount: new DraftCount({ min: 1, max: 2 }) });
    const teams = [
      buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] }),
      buildTeam({ pickLog: [] }),
    ];
    const draft = buildDraft({ counter: 1, teams });

    expect(isDraftComplete(tournament, draft)).toBe(false);
  });
});

describe("tier requirement feasibility (canBeDrafted / canBeDraftedWithReason)", () => {
  function buildRequirementTierList() {
    return buildTierList({
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
        ["bulbasaur", new TierListPokemon({ name: "Bulbasaur", tierId: tierId("A") })],
      ]),
    });
  }

  it("rejects a pick that would leave no roster slots to meet a required tier", async () => {
    const tierList = buildRequirementTierList();
    const tournament = buildTournament(tierList, {
      draftCount: new DraftCount({ min: 1, max: 2 }),
      tierRequirements: [{ tierId: tierId("S"), required: 1 }],
    });
    const draft = buildDraft({ teams: [] });
    const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });

    await expect(
      canBeDrafted(tournament, draft, team, { pokemonId: "bulbasaur" } as any),
    ).resolves.toBe(false);
    await expect(
      canBeDraftedWithReason(tournament, draft, team, { pokemonId: "bulbasaur" } as any),
    ).resolves.toEqual({
      canDraft: false,
      reason: "Not enough roster spots are left for the tier requirements",
    });
  });

  it("allows a pick that fills the only remaining required-tier slot", async () => {
    const tierList = buildRequirementTierList();
    const tournament = buildTournament(tierList, {
      draftCount: new DraftCount({ min: 1, max: 2 }),
      tierRequirements: [{ tierId: tierId("S"), required: 1 }],
    });
    const draft = buildDraft({ teams: [] });
    const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });

    await expect(
      canBeDrafted(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
  });

  it("is a no-op when no tier requirements are configured", async () => {
    const tierList = buildRequirementTierList();
    const tournament = buildTournament(tierList, { tierRequirements: [] });
    const draft = buildDraft({ teams: [] });
    const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });

    await expect(
      canBeDrafted(tournament, draft, team, { pokemonId: "bulbasaur" } as any),
    ).resolves.toBe(true);
  });
});
