import { Types } from "mongoose";
import {
  awaitingTeamId,
  freeAgentProblem,
  rosterRuleProblem,
  RosterRules,
} from "./trades";

const side = (team?: Types.ObjectId) => ({ team, pokemon: [] });

const COSTS: Record<string, [string, number]> = {
  gengar: ["high", 10],
  pikachu: ["low", 4],
  raichu: ["low", 5],
};

const tierList = {
  pokemon: new Map(
    Object.entries(COSTS).map(([id, [tierId]]) => [id, { tierId }]),
  ),
  getPokemonCost: (id: string) => COSTS[id]?.[1],
  getTierById: (id: string) => ({ name: id === "high" ? "High" : "Low" }),
  isDraftable: (id: string) => id in COSTS,
} as any;

describe("awaitingTeamId", () => {
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();
  const trade = (overrides: object = {}) =>
    ({
      side1: side(a),
      side2: side(b),
      timestamp: new Date(),
      status: "PENDING",
      ...overrides,
    }) as any;

  it("waits on the team that didn't propose the trade", () => {
    expect(awaitingTeamId(trade({ proposedBy: a }))).toBe(b.toString());
    expect(awaitingTeamId(trade({ proposedBy: b }))).toBe(a.toString());
  });

  it("waits on nobody once agreed, settled, or with free agents", () => {
    expect(awaitingTeamId(trade({ agreedAt: new Date() }))).toBeNull();
    expect(awaitingTeamId(trade({ status: "APPROVED" }))).toBeNull();
    expect(awaitingTeamId(trade({ side2: side() }))).toBeNull();
  });
});

describe("rosterRuleProblem", () => {
  const problem = (
    before: string[],
    after: string[],
    rules: Partial<RosterRules> = {},
  ) =>
    rosterRuleProblem({
      teamName: "Owls",
      before: before.map((id) => ({ id })),
      after: after.map((id) => ({ id })),
      tierList,
      rules: { draftCount: { min: 1, max: 2 }, ...rules },
    });

  it("keeps rosters within their size", () => {
    expect(problem(["gengar"], ["gengar", "pikachu"])).toBeNull();
    expect(problem(["gengar", "pikachu"], ["gengar", "pikachu", "raichu"])).toBe(
      "Owls would have 3 Pokémon, over the limit of 2.",
    );
    expect(problem(["gengar"], [])).toBe(
      "Owls would have 0 Pokémon, under the minimum of 1.",
    );
  });

  it("keeps rosters within the budget, unless the trade lowers the cost", () => {
    expect(problem(["pikachu"], ["gengar"], { pointTotal: 8 })).toBe(
      "Owls's roster would cost 10 points, over the budget of 8.",
    );
    expect(
      problem(["pikachu"], ["gengar"], { pointTotal: 8, enforceBudget: false }),
    ).toBeNull();
    expect(problem(["gengar"], ["raichu"], { pointTotal: 4 })).toBeNull();
  });

  it("keeps tier limits while they are enforced", () => {
    const tierRequirements = [
      { tierId: "high", required: 1, max: 1 },
      { tierId: "low", required: 0, max: 1 },
    ];
    expect(problem(["gengar"], ["pikachu"], { tierRequirements })).toBe(
      "Owls would have 0 from High, under the 1 required.",
    );
    expect(
      problem(["gengar", "pikachu"], ["raichu", "pikachu"], {
        tierRequirements: [tierRequirements[1]],
      }),
    ).toBe("Owls would have 2 from Low, over the limit of 1.");
    expect(
      problem(["gengar"], ["pikachu"], {
        tierRequirements,
        enforceTierLimits: false,
      }),
    ).toBeNull();
  });
});

describe("freeAgentProblem", () => {
  it("refuses Pokémon that are taken or not on the list", () => {
    expect(freeAgentProblem(["pikachu"], new Set(), tierList)).toBeNull();
    expect(freeAgentProblem(["pikachu"], new Set(["pikachu"]), tierList)).toBe(
      "Pikachu is already on a team.",
    );
    expect(freeAgentProblem(["mew"], new Set(), tierList)).toBe(
      "Mew can't be drafted in this tournament.",
    );
  });
});
