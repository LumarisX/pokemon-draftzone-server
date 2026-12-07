import { Types } from "mongoose";
import {
  calculateCanDraft,
  calculateCanDraftCounts,
  calculateCurrentPick,
  calculateTeamTimer,
  cancelSkipTime,
  canTeamDraft,
  drawTeamOrder,
  generatePickOrder,
  getCurrentPickingTeam,
  getCurrentPositionInRound,
  getCurrentRound,
  getDocumentId,
  getDraftOrder,
  getPokemonIdFromDraft,
  isAlreadyDrafted,
  isPreDraftStatus,
  orderHidden,
  picksUntilTurn,
  seatLateTeams,
} from "./pick-order";

function buildTeam(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    pickLog: [],
    picks: [],
    skipCount: 0,
    ...overrides,
  } as any;
}

function buildDraft(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    status: "IN_PROGRESS",
    sequentialTurns: true,
    orderProgression: "snake",
    useRandomSeeding: false,
    counter: 0,
    teams: [],
    ...overrides,
  } as any;
}

function pick(pokemonId: string) {
  return { pokemon: { id: pokemonId }, timestamp: new Date() };
}

describe("getPokemonIdFromDraft", () => {
  it("returns the picked Pokemon's id", () => {
    expect(getPokemonIdFromDraft(pick("pikachu") as any)).toBe("pikachu");
  });
});

describe("getDocumentId", () => {
  it("stringifies a bare ObjectId", () => {
    const id = new Types.ObjectId();
    expect(getDocumentId(id)).toBe(id.toString());
  });

  it("stringifies a document's _id", () => {
    const id = new Types.ObjectId();
    expect(getDocumentId({ _id: id })).toBe(id.toString());
  });
});

describe("isPreDraftStatus", () => {
  it("treats PRE_DRAFT as pre-draft", () => {
    expect(isPreDraftStatus("PRE_DRAFT")).toBe(true);
  });

  it("treats IN_PROGRESS, PAUSED, and COMPLETED as not pre-draft", () => {
    expect(isPreDraftStatus("IN_PROGRESS")).toBe(false);
    expect(isPreDraftStatus("PAUSED")).toBe(false);
    expect(isPreDraftStatus("COMPLETED")).toBe(false);
  });
});

describe("drawTeamOrder", () => {
  it("shuffles with the random source it is given", () => {
    const picks = [0, 1, 0];
    const order = drawTeamOrder(["a", "b", "c", "d"], () => picks.shift()!);

    expect(order).toEqual(["c", "d", "b", "a"]);
  });

  it("keeps every team exactly once", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];

    expect([...drawTeamOrder(ids)].sort()).toEqual(ids);
  });
});

describe("seatLateTeams", () => {
  it("drops teams that left and seats new ones at a random slot", () => {
    const result = seatLateTeams(["a", "b", "c"], ["a", "c", "d"], () => 1);

    expect(result.order).toEqual(["a", "d", "c"]);
    expect(result.seated).toEqual([{ id: "d", position: 1 }]);
  });

  it("changes nothing when the pool is unchanged", () => {
    const result = seatLateTeams(["b", "a"], ["a", "b"]);

    expect(result.order).toEqual(["b", "a"]);
    expect(result.seated).toEqual([]);
  });
});

describe("getDraftOrder", () => {
  it("returns the same array reference when there's only one team", () => {
    const teams = [buildTeam()];
    const draft = buildDraft({ teams, useRandomSeeding: true });

    expect(getDraftOrder(draft)).toBe(teams);
  });

  it("returns the same array reference when random seeding is disabled", () => {
    const teams = [buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, useRandomSeeding: false });

    expect(getDraftOrder(draft)).toBe(teams);
  });

  it("lists an undrawn random pool by name before the draft starts", () => {
    const teams = [
      buildTeam({ teamName: "Charlie" }),
      buildTeam({ teamName: "Alpha" }),
      buildTeam({ teamName: "Bravo" }),
    ];
    const draft = buildDraft({ teams, useRandomSeeding: true, status: "PRE_DRAFT" });

    expect(getDraftOrder(draft).map((t: any) => t.teamName)).toEqual([
      "Alpha",
      "Bravo",
      "Charlie",
    ]);
    expect(orderHidden(draft)).toBe(true);
  });

  it("uses the drawn order once a random pool is drawn", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const draft = buildDraft({
      teams: [teamA, teamB],
      useRandomSeeding: true,
      status: "PRE_DRAFT",
      orderDrawnAt: new Date(),
      teamOrder: [teamB._id, teamA._id],
    });

    expect(getDraftOrder(draft).map((t: any) => t.teamName)).toEqual(["B", "A"]);
    expect(orderHidden(draft)).toBe(false);
  });

  it("falls back to the old shuffle for a pool that started before draws were stored", () => {
    const teamA = buildTeam({ _id: new Types.ObjectId("000000000000000000000001"), teamName: "A" });
    const teamB = buildTeam({ _id: new Types.ObjectId("000000000000000000000002"), teamName: "B" });
    const teamC = buildTeam({ _id: new Types.ObjectId("000000000000000000000003"), teamName: "C" });
    const teamD = buildTeam({ _id: new Types.ObjectId("000000000000000000000004"), teamName: "D" });
    const draft = buildDraft({
      _id: new Types.ObjectId("aaaaaaaaaaaaaaaaaaaaaaaa"),
      teams: [teamA, teamB, teamC, teamD],
      useRandomSeeding: true,
    });

    const result = getDraftOrder(draft);

    expect(result.map((t: any) => t.teamName)).toEqual(["C", "A", "B", "D"]);
    expect(getDraftOrder(draft).map((t: any) => t.teamName)).toEqual(["C", "A", "B", "D"]);
  });

  it("produces a permutation (never drops or duplicates a team)", () => {
    const teams = [buildTeam(), buildTeam(), buildTeam(), buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, useRandomSeeding: true });

    const result = getDraftOrder(draft);

    expect(result).toHaveLength(teams.length);
    expect(new Set(result)).toEqual(new Set(teams));
  });

  it("applies a manual teamOrder when random seeding is disabled", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const teamC = buildTeam({ teamName: "C" });
    const draft = buildDraft({
      teams: [teamA, teamB, teamC],
      useRandomSeeding: false,
      teamOrder: [teamC._id, teamA._id, teamB._id],
    });

    const result = getDraftOrder(draft);

    expect(result.map((t: any) => t.teamName)).toEqual(["C", "A", "B"]);
  });

  it("appends teams missing from teamOrder (e.g. joined after the order was set)", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const teamC = buildTeam({ teamName: "C" });
    const draft = buildDraft({
      teams: [teamA, teamB, teamC],
      useRandomSeeding: false,
      teamOrder: [teamB._id],
    });

    const result = getDraftOrder(draft);

    expect(result.map((t: any) => t.teamName)).toEqual(["B", "A", "C"]);
  });

  it("filters out ids in teamOrder for teams no longer in the draft", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const removedTeamId = new Types.ObjectId();
    const draft = buildDraft({
      teams: [teamA, teamB],
      useRandomSeeding: false,
      teamOrder: [removedTeamId, teamB._id, teamA._id],
    });

    const result = getDraftOrder(draft);

    expect(result.map((t: any) => t.teamName)).toEqual(["B", "A"]);
  });
});

describe("generatePickOrder", () => {
  const teams = [buildTeam({ teamName: "A" }), buildTeam({ teamName: "B" }), buildTeam({ teamName: "C" })];

  it("repeats the same order every round for linear progression", () => {
    const result = generatePickOrder(teams, 3, "linear");

    expect(result.map((t: any) => t.teamName)).toEqual([
      "A", "B", "C",
      "A", "B", "C",
      "A", "B", "C",
    ]);
  });

  it("reverses every odd round for snake progression", () => {
    const result = generatePickOrder(teams, 3, "snake");

    expect(result.map((t: any) => t.teamName)).toEqual([
      "A", "B", "C",
      "C", "B", "A",
      "A", "B", "C",
    ]);
  });

  it("returns an empty array for zero rounds", () => {
    expect(generatePickOrder(teams, 0, "snake")).toEqual([]);
  });
});

describe("calculateCanDraft", () => {
  it("returns an empty array when the draft isn't in progress", () => {
    const teams = [buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, status: "PAUSED" });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraft(draft, pickOrder)).toEqual([]);
  });

  it("lets every team draft at once when turns aren't sequential (one entry per pick slot)", () => {
    const teams = [buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, sequentialTurns: false });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    const result = calculateCanDraft(draft, pickOrder);

    expect(result).toEqual(pickOrder.map((t: any) => t._id.toString()));
  });

  it("only allows the current picker at the start of a sequential snake draft", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const teamC = buildTeam({ teamName: "C" });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 0 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraft(draft, pickOrder)).toEqual([teamA._id.toString()]);
  });

  it("allows a lagging team to catch up alongside the current picker", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [] });
    const teamB = buildTeam({ teamName: "B", pickLog: [] });
    const teamC = buildTeam({ teamName: "C", pickLog: [] });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 1 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    const result = calculateCanDraft(draft, pickOrder);

    expect(result.sort()).toEqual(
      [teamA._id.toString(), teamB._id.toString()].sort(),
    );
  });

  it("excludes a team that has already used its expected pick(s)", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
    const teamB = buildTeam({ teamName: "B", pickLog: [] });
    const teamC = buildTeam({ teamName: "C", pickLog: [] });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 1 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    const result = calculateCanDraft(draft, pickOrder);

    expect(result).toEqual([teamB._id.toString()]);
  });

  it("follows the turn order for linear progression", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
    const teamB = buildTeam({ teamName: "B", pickLog: [pick("squirtle")] });
    const teams = [teamA, teamB];
    const draft = buildDraft({ teams, orderProgression: "linear", counter: 2 });
    const pickOrder = generatePickOrder(teams, 2, "linear");

    expect(calculateCanDraft(draft, pickOrder)).toEqual([
      teamA._id.toString(),
    ]);
  });
});

describe("calculateCanDraftCounts", () => {
  it("returns an empty map when the draft isn't in progress", () => {
    const teams = [buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, status: "PAUSED" });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({});
  });

  it("gives every team every remaining round at once when turns aren't sequential", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const teams = [teamA, teamB];
    const draft = buildDraft({ teams, sequentialTurns: false });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 2,
      [teamB._id.toString()]: 2,
    });
  });

  it("excludes a team that has used all its rounds when turns aren't sequential", () => {
    const teamA = buildTeam({
      teamName: "A",
      pickLog: [pick("pikachu")],
    });
    const teamB = buildTeam({ teamName: "B", pickLog: [] });
    const teams = [teamA, teamB];
    const draft = buildDraft({ teams, sequentialTurns: false });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 1,
      [teamB._id.toString()]: 2,
    });
  });

  it("gives the current picker a count of 1 with no backlog", () => {
    const teamA = buildTeam({ teamName: "A" });
    const teamB = buildTeam({ teamName: "B" });
    const teamC = buildTeam({ teamName: "C" });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 0 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 1,
    });
  });

  it("gives a lagging team a count of 2 to catch up on a full backlog", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [] });
    const teamB = buildTeam({
      teamName: "B",
      pickLog: [pick("squirtle"), pick("wartortle")],
    });
    const teamC = buildTeam({
      teamName: "C",
      pickLog: [pick("charmander"), pick("charmeleon")],
    });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 5 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 2,
    });
  });

  it("excludes a team that has already used its expected pick(s)", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
    const teamB = buildTeam({ teamName: "B", pickLog: [] });
    const teamC = buildTeam({ teamName: "C", pickLog: [] });
    const teams = [teamA, teamB, teamC];
    const draft = buildDraft({ teams, counter: 1 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamB._id.toString()]: 1,
    });
  });

  it("counts a skipped team's backlog for linear progression", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [] });
    const teamB = buildTeam({ teamName: "B", pickLog: [pick("squirtle")] });
    const teams = [teamA, teamB];
    const draft = buildDraft({ teams, orderProgression: "linear", counter: 2 });
    const pickOrder = generatePickOrder(teams, 2, "linear");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 2,
    });
  });

  it("counts what each team owes once every turn has run", () => {
    const teamA = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
    const teamB = buildTeam({
      teamName: "B",
      pickLog: [pick("squirtle"), pick("wartortle")],
    });
    const teams = [teamA, teamB];
    const draft = buildDraft({ teams, counter: 4 });
    const pickOrder = generatePickOrder(teams, 2, "snake");

    expect(calculateCanDraftCounts(draft, pickOrder)).toEqual({
      [teamA._id.toString()]: 1,
    });
  });
});

describe("calculateCurrentPick / getCurrentRound / getCurrentPositionInRound", () => {
  it("derives round and position from counter and team count", () => {
    const teams = [buildTeam(), buildTeam(), buildTeam()];
    const draft = buildDraft({ teams, counter: 4 });

    expect(getCurrentRound(draft)).toBe(1);
    expect(getCurrentPositionInRound(draft)).toBe(1);
    expect(calculateCurrentPick(draft)).toEqual({
      round: 1,
      position: 1,
      skipTime: undefined,
    });
  });
});

describe("picksUntilTurn", () => {
  const teamA = buildTeam({ teamName: "A" });
  const teamB = buildTeam({ teamName: "B" });
  const teamC = buildTeam({ teamName: "C" });
  const teams = [teamA, teamB, teamC];
  const id = (team: { _id: Types.ObjectId }) => team._id.toString();

  it("is zero when the team is on the clock", () => {
    const draft = buildDraft({ teams, counter: 1 });
    expect(picksUntilTurn(draft, id(teamB), 2)).toBe(0);
  });

  it("counts the picks before the team's next turn in a snake", () => {
    const draft = buildDraft({ teams, counter: 1 });
    expect(picksUntilTurn(draft, id(teamA), 2)).toBe(4);
    expect(picksUntilTurn(draft, id(teamC), 2)).toBe(1);
  });

  it("follows a linear order", () => {
    const draft = buildDraft({ teams, counter: 2, orderProgression: "linear" });
    expect(picksUntilTurn(draft, id(teamA), 2)).toBe(1);
  });

  it("is null once the team has no turns left", () => {
    const draft = buildDraft({ teams, counter: 5 });
    expect(picksUntilTurn(draft, id(teamB), 2)).toBeNull();
  });

  it("is null for a team outside the draft", () => {
    const draft = buildDraft({ teams, counter: 0 });
    expect(picksUntilTurn(draft, id(buildTeam()), 2)).toBeNull();
  });
});

describe("getCurrentPickingTeam", () => {
  const teamA = buildTeam({ teamName: "A" });
  const teamB = buildTeam({ teamName: "B" });
  const teamC = buildTeam({ teamName: "C" });
  const teams = [teamA, teamB, teamC];

  it("returns null when there are no teams", () => {
    const draft = buildDraft({ teams: [] });
    expect(getCurrentPickingTeam(draft, 2)).toBeNull();
  });

  it("picks by position within the (non-reversed) round for an even round", () => {
    const draft = buildDraft({ teams, counter: 1 });
    expect(getCurrentPickingTeam(draft, 2)?.teamName).toBe("B");
  });

  it("reverses the order for odd (snake) rounds", () => {
    const draft = buildDraft({ teams, counter: 3 });
    expect(getCurrentPickingTeam(draft, 2)?.teamName).toBe("C");
  });

  it("returns null once every turn has been taken", () => {
    const draft = buildDraft({ teams, counter: 6 });
    expect(getCurrentPickingTeam(draft, 2)).toBeNull();
    expect(getCurrentPickingTeam(draft, 3)?.teamName).toBe("A");
  });
});

describe("calculateTeamTimer", () => {
  it("returns the base timer when there have been no skips", () => {
    expect(calculateTeamTimer(120, 0)).toBe(120);
  });

  it("halves the timer per skip", () => {
    expect(calculateTeamTimer(120, 1)).toBe(60);
    expect(calculateTeamTimer(120, 2)).toBe(30);
  });

  it("never goes below the 30-second floor", () => {
    expect(calculateTeamTimer(120, 3)).toBe(30);
    expect(calculateTeamTimer(120, 10)).toBe(30);
  });

  it("defaults the base timer to 30 when undefined", () => {
    expect(calculateTeamTimer(undefined, 0)).toBe(30);
  });
});

describe("canTeamDraft", () => {
  const teamA = buildTeam({ teamName: "A" });
  const teamB = buildTeam({ teamName: "B" });
  const teamC = buildTeam({ teamName: "C" });
  const teams = [teamA, teamB, teamC];

  it("returns false when the draft isn't in progress", async () => {
    const draft = buildDraft({ teams, status: "PAUSED", counter: 1 });
    await expect(canTeamDraft(draft, teamB, 2)).resolves.toBe(false);
  });

  it("allows the current picker who hasn't picked yet this round", async () => {
    const draft = buildDraft({ teams, counter: 1 });
    await expect(canTeamDraft(draft, teamB, 2)).resolves.toBe(true);
  });

  it("disallows the current picker once they've already picked this round", async () => {
    const pickedB = buildTeam({ teamName: "B", pickLog: [pick("pikachu")] });
    const draft = buildDraft({ teams: [teamA, pickedB, teamC], counter: 1 });
    await expect(canTeamDraft(draft, pickedB, 2)).resolves.toBe(false);
  });

  it("disallows a team whose turn in this round hasn't come up yet", async () => {
    const draft = buildDraft({ teams, counter: 1 });
    await expect(canTeamDraft(draft, teamC, 2)).resolves.toBe(false);
  });

  it("allows any team immediately when turns aren't sequential", async () => {
    const draft = buildDraft({ teams, sequentialTurns: false });
    await expect(canTeamDraft(draft, teamA, 2)).resolves.toBe(true);
    await expect(canTeamDraft(draft, teamC, 2)).resolves.toBe(true);
  });

  it("allows a team that's behind to catch up", async () => {
    const draft = buildDraft({ teams, counter: 1 });
    await expect(canTeamDraft(draft, teamA, 2)).resolves.toBe(true);
  });

  it("disallows a full roster even when turns aren't sequential", async () => {
    const full = buildTeam({ pickLog: [pick("pikachu"), pick("raichu")] });
    const draft = buildDraft({ teams: [full], sequentialTurns: false });
    await expect(canTeamDraft(draft, full, 2)).resolves.toBe(false);
  });

  it("lets a team that owes picks make them up after every turn has run", async () => {
    const owing = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
    const done = buildTeam({
      teamName: "B",
      pickLog: [pick("squirtle"), pick("wartortle")],
    });
    const draft = buildDraft({ teams: [owing, done], counter: 4 });
    await expect(canTeamDraft(draft, owing, 2)).resolves.toBe(true);
    await expect(canTeamDraft(draft, done, 2)).resolves.toBe(false);
  });
});

describe("isAlreadyDrafted", () => {
  it("returns true when any team has picked the Pokemon", () => {
    const teamA = buildTeam({ pickLog: [pick("pikachu")] });
    const teamB = buildTeam({ pickLog: [] });
    const draft = buildDraft({ teams: [teamA, teamB] });

    expect(isAlreadyDrafted(draft, "pikachu")).toBe(true);
    expect(isAlreadyDrafted(draft, "charizard")).toBe(false);
  });
});

describe("cancelSkipTime", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("sets remainingTime to the seconds left until skipTime", () => {
    const draft = buildDraft({ skipTime: new Date("2026-01-01T00:00:30.000Z") });

    cancelSkipTime(draft);

    expect(draft.remainingTime).toBe(30);
  });

  it("leaves remainingTime unset when there is no skipTime", () => {
    const draft = buildDraft({ skipTime: undefined, remainingTime: 42 });

    cancelSkipTime(draft);

    expect(draft.remainingTime).toBeUndefined();
  });

  it("clamps remainingTime to 0 when skipTime has already passed", () => {
    const draft = buildDraft({ skipTime: new Date("2025-12-31T23:59:30.000Z") });

    cancelSkipTime(draft);

    expect(draft.remainingTime).toBe(0);
  });
});
