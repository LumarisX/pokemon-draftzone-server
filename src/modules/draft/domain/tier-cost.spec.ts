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
  teamHasEnoughPoints,
} from "./tier-cost";

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: { kind: "user", sub: overrides.createdBy ?? "auth0|owner" },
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

describe("teamHasEnoughPoints", () => {
  it("returns false for a Pokemon the tier list doesn't track at all", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "mew" } as any),
    ).resolves.toBe(false);
  });

  it("returns true (no budget constraint) when the tournament has no pointTotal", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList);
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
  });

  it("treats a pointTotal of exactly 0 as a real budget, not as unlimited", async () => {
    const tierList = buildTierList();
    const tournament = buildTournament(tierList, { pointTotal: 0 });
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(false);
  });

  it("allows a zero-cost pick under a pointTotal of 0", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 0 }), new Tier({ id: tierId("A"), name: "A", cost: 5 })],
    });
    const tournament = buildTournament(tierList, { pointTotal: 0 });
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
  });

  it("allows drafting in an all-zero-cost tier list even with several required picks remaining", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 0 }), new Tier({ id: tierId("A"), name: "A", cost: 0 })],
    });
    const tournament = buildTournament(tierList, {
      pointTotal: 0,
      draftCount: new DraftCount({ min: 11, max: 11 }),
    });
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
  });

  it("allows spending up to the budget minus what must be reserved for remaining minimum picks", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 17 })],
    });
    const tournament = buildTournament(tierList, {
      pointTotal: 20,
      draftCount: new DraftCount({ min: 4, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
  });

  it("rejects a pick that would exceed the reserved-for-minimum-picks ceiling", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 18 })],
    });
    const tournament = buildTournament(tierList, {
      pointTotal: 20,
      draftCount: new DraftCount({ min: 4, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam();

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(false);
  });

  it("stops reserving budget once the minimum pick count has already been met", async () => {
    const tierList = buildTierList({
      tiers: [new Tier({ id: tierId("S"), name: "S", cost: 16 })],
    });
    const tournament = buildTournament(tierList, {
      pointTotal: 20,
      draftCount: new DraftCount({ min: 4, max: 6 }),
    });
    const draft = buildDraft();
    const team = buildTeam({
      pickLog: [
        { pokemon: { id: "0" } }, { pokemon: { id: "1" } },
        { pokemon: { id: "2" } }, { pokemon: { id: "3" } },
      ],
    });

    await expect(
      teamHasEnoughPoints(tournament, draft, team, { pokemonId: "pikachu" } as any),
    ).resolves.toBe(true);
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
      reason: "Team does not have enough points to draft this Pokemon",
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
});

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

  it("skips banned and untiered Pokémon when looking for a pick", () => {
    const tierList = buildTierList({
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S"), banned: true })],
        ["charizard", new TierListPokemon({ name: "Charizard" })],
      ]),
    });
    const tournament = buildTournament(tierList);

    expect(isTeamDoneDrafting(tournament, buildDraft(), buildTeam())).toBe(true);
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
      reason: "Drafting this Pokemon would make it impossible to meet tier requirements",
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
