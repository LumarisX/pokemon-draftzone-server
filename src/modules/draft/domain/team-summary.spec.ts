import {
  DraftCount,
  Tier,
  TierList,
  TierListPokemon,
} from "@modules/tier-list/tier-list.domain";
import { tierId } from "../../tier-list/tier-list.test-ids";
import { Types } from "mongoose";
import { getDraftDetails, getTeamsWithCoachStatus, isCoach } from "./team-summary";
import { draftClockRules } from "./draft-clock";

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map([
      ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
    ]),
    tiers: [new Tier({ id: tierId("S"), name: "S", cost: 10 }), new Tier({ id: tierId("A"), name: "A", cost: 5 })],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    logo: "logo-key",
    coach: { auth0Id: "auth0|coach-1", timezone: "America/Los_Angeles" },
    pickLog: [],
    picks: [],
    skipCount: 0,
    ...overrides,
  };
  const seat = (overrides.primaryCoach ?? team.coach) as
    | Record<string, unknown>
    | undefined;
  const primaryCoach = seat
    ? { _id: new Types.ObjectId(), ...seat }
    : undefined;
  return {
    ...team,
    coach: primaryCoach,
    primaryCoach,
    coaches: overrides.coaches ?? (primaryCoach ? [primaryCoach] : []),
  } as any;
}

function buildTournament(overrides: Record<string, unknown> = {}) {
  const tierList = (overrides.tierList as TierList | undefined) ?? buildTierList();
  return {
    name: "Spring League",
    logo: "league-logo",
    tierList,
    draftCount: new DraftCount({ min: 1, max: 3 }),
    pointTotal: 100,
    tierRequirements: [],
    draftClock: draftClockRules(undefined),
    ...overrides,
  } as any;
}

describe("getTeamsWithCoachStatus", () => {
  it("flags isCoach for the team whose coach matches the requesting user", async () => {
    const teamA = buildTeam({ coach: { auth0Id: "auth0|coach-1" } });
    const teamB = buildTeam({ coach: { auth0Id: "auth0|coach-2" } });
    const draft = { teams: [teamA, teamB] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|coach-1", 3);

    expect(result.find((t) => t.id === teamA._id.toString())?.isCoach).toBe(true);
    expect(result.find((t) => t.id === teamB._id.toString())?.isCoach).toBe(false);
  });

  it("sorts the requesting coach's own team first", async () => {
    const teamA = buildTeam({ teamName: "Not Mine", coach: { auth0Id: "auth0|other" } });
    const teamB = buildTeam({ teamName: "Mine", coach: { auth0Id: "auth0|me" } });
    const draft = { teams: [teamA, teamB] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|me", 3);

    expect(result[0].name).toBe("Mine");
  });

  it("includes draftPicks (with name/tier/cost) for every team, regardless of coach status", async () => {
    const team = buildTeam({
      coach: { auth0Id: "auth0|other" },
      pickLog: [{ pokemon: { id: "pikachu" }, addons: undefined }],
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|me", 3);

    expect(result[0].draft).toEqual([
      {
        id: "pikachu",
        name: "Pikachu",
        tier: "S",
        cost: 10,
        types: ["Electric"],
        capt: { tera: undefined },
      },
    ]);
  });

  it("flags capt.tera as true (never false) only when Tera Captain is selected", async () => {
    const team = buildTeam({
      pickLog: [{ pokemon: { id: "pikachu" }, addons: ["Tera Captain"] }],
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|coach-1", 3);

    expect(result[0].draft[0].capt).toEqual({ tera: true });
  });

  it("only exposes queued picks (`picks`) to the team's own coach", async () => {
    const queuedPicks = [[{ pokemonId: "charizard", addons: undefined }]];
    const ownTeam = buildTeam({ coach: { auth0Id: "auth0|me" }, picks: queuedPicks });
    const otherTeam = buildTeam({ coach: { auth0Id: "auth0|other" }, picks: queuedPicks });
    const draft = { teams: [ownTeam, otherTeam] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|me", 3);

    const ownResult = result.find((t) => t.id === ownTeam._id.toString())!;
    const otherResult = result.find((t) => t.id === otherTeam._id.toString())!;
    expect(ownResult.picks).toHaveLength(3);
    expect(ownResult.picks[0][0]).toMatchObject({ id: "charizard", name: "Charizard" });
    expect(ownResult.picks[1]).toEqual([]);
    expect(otherResult.picks).toEqual([]);
  });

  it("pads the coach's own queued picks with empty rounds up to the remaining round count", async () => {
    const team = buildTeam({
      coach: { auth0Id: "auth0|me" },
      pickLog: [{ pokemon: { id: "pikachu" } }], // 1 pick made, 2 rounds remain (numberOfRounds=3)
      picks: [[{ pokemonId: "charizard" }]],
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|me", 3);

    expect(result[0].picks).toHaveLength(2);
    expect(result[0].picks[1]).toEqual([]);
  });

  it("sums pointTotal only across picks that resolved to a real tier", async () => {
    const team = buildTeam({
      pickLog: [
        { pokemon: { id: "pikachu" } }, // tiered, cost 10
        { pokemon: { id: "mew" } }, // untracked by the tier list
      ],
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|coach-1", 3);

    expect(result[0].pointTotal).toBe(10);
  });

  it("adds addon cost on top of the base tier cost in a draft pick's total", async () => {
    const team = buildTeam({
      pickLog: [{ pokemon: { id: "charizard" }, addons: ["Tera Captain"] }],
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament({
      tierList: buildTierList({
        pokemon: new Map([
          [
            "charizard",
            new TierListPokemon({
              name: "Charizard",
              tierId: tierId("A"),
              addons: [{ name: "Tera Captain", cost: 2 }],
            }),
          ],
        ]),
      }),
    });

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|coach-1", 3);

    expect(result[0].draft[0].cost).toBe(7);
  });

  it("carries over the coach's timezone and the team's skipCount", async () => {
    const team = buildTeam({
      coach: { auth0Id: "auth0|coach-1", timezone: "Europe/London" },
      skipCount: 3,
    });
    const draft = { teams: [team] } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, "auth0|coach-1", 3);

    expect(result[0].timezone).toBe("Europe/London");
    expect(result[0].skipCount).toBe(3);
  });

  it("gives each team its turn length after the skip penalty", async () => {
    const team = buildTeam({ coach: { auth0Id: "auth0|coach-1" }, skipCount: 2 });
    const draft = { teams: [team], timerLength: 3600 } as any;
    const tournament = buildTournament();

    const result = await getTeamsWithCoachStatus(draft, tournament, undefined, 3);

    expect(result[0].turnLength).toBe(900);
  });
});

describe("isCoach", () => {
  it("populates the memberships and matches an active seat", async () => {
    const team = {
      _id: new Types.ObjectId(),
      coaches: [{ _id: new Types.ObjectId(), auth0Id: "auth0|coach-1" }],
      populate: jest.fn().mockImplementation(function (this: any) {
        return Promise.resolve(this);
      }),
    } as any;

    await expect(isCoach(team, "auth0|coach-1")).resolves.toBe(true);
    expect(team.populate).toHaveBeenCalledWith("coaches");

    await expect(isCoach(team, "auth0|other")).resolves.toBe(false);
  });

  it("does not match a coach who has left the team", async () => {
    const team = {
      _id: new Types.ObjectId(),
      coaches: [
        {
          _id: new Types.ObjectId(),
          auth0Id: "auth0|coach-1",
          leftAt: new Date("2026-03-01"),
        },
      ],
      populate: jest.fn().mockImplementation(function (this: any) {
        return Promise.resolve(this);
      }),
    } as any;

    await expect(isCoach(team, "auth0|coach-1")).resolves.toBe(false);
  });
});

describe("getDraftDetails", () => {
  it("assembles the combined draft + tournament + team summary", async () => {
    const teamA = buildTeam({ teamName: "A", coach: { auth0Id: "auth0|me" } });
    const teamB = buildTeam({ teamName: "B", coach: { auth0Id: "auth0|other" } });
    const draft = {
      teams: [teamA, teamB],
      name: "Spring Draft",
      orderProgression: "snake",
      sequentialTurns: true,
      visibility: "ALL",
      allowRemovals: false,
      status: "IN_PROGRESS",
      counter: 0,
      skipTime: undefined,
      useRandomSeeding: false,
      _id: new Types.ObjectId(),
    } as any;
    const tournament = Object.assign(buildTournament(), { staff: [] });

    const result = await getDraftDetails(tournament, draft, "auth0|me");

    expect(result.leagueName).toBe("Spring League");
    expect(result.poolName).toBe("Spring Draft");
    expect(result.orderProgression).toBe("snake");
    expect(result.rounds).toBe(3);
    expect(result.roundSeats).toEqual([
      [0, 1],
      [1, 0],
      [0, 1],
    ]);
    expect(result.teams).toHaveLength(2);
    expect(result.teams[0].name).toBe("A");
    expect(result.canDraft).toEqual([teamA._id.toString()]);
    expect(result.currentPick).toEqual({
      round: 0,
      position: 0,
      skipTime: undefined,
      pauses: [],
    });
    expect(result.points).toBe(100);
    expect(result.logo).toBe("league-logo");
  });
});
