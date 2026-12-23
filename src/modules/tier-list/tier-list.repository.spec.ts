import { TransactionRunner } from "@core/database/transaction-runner";
import { Connection, Model, Types } from "mongoose";
import { TierListRepository, previewOf } from "./tier-list.repository";
import { TierListDocument } from "./tier-list.schema";
import { applyState, emptyState } from "./tier-list.state";
import { tierId } from "./tier-list.test-ids";

const ID = new Types.ObjectId();

type Stored = {
  version?: number;
  visibility: string;
  pokemonName: string;
};

describe("TierListRepository.browse", () => {
  const LEAGUE = new Types.ObjectId();

  async function matched(scope: "mine" | "leagues" | "public", sub?: string) {
    const aggregate = jest.fn((_stages: { $match: { $and: unknown[] } }[]) => ({
      exec: async () => [],
    }));
    const repo = new TierListRepository(
      {
        aggregate,
        countDocuments: () => ({ exec: async () => 0 }),
      } as unknown as Model<TierListDocument>,
      {} as never,
    );
    await repo.browse({
      scope,
      sub,
      leagueRoles: new Map([[LEAGUE.toString(), "organizer"]]),
      sort: "updated",
      limit: 10,
      skip: 0,
    });
    return aggregate.mock.calls[0][0][0].$match.$and;
  }

  it("puts only lists their owner made public in Find", async () => {
    expect(await matched("public")).toEqual([
      { deletedAt: { $exists: false } },
      { "settings.isPublic": true },
    ]);
  });

  it("keeps your own lists out of the ones your leagues let you edit", async () => {
    expect(await matched("leagues", "auth0|me")).toEqual([
      { deletedAt: { $exists: false } },
      { editableBy: { $in: [LEAGUE] }, "owner.sub": { $ne: "auth0|me" } },
    ]);
    expect(await matched("mine", "auth0|me")).toEqual([
      { deletedAt: { $exists: false } },
      { "owner.sub": { $eq: "auth0|me" } },
    ]);
  });
});

describe("TierListRepository.browse order", () => {
  async function stages(filter: { featuredFirst?: boolean; officialFirst?: boolean }) {
    const aggregate = jest.fn((_stages: Record<string, unknown>[]) => ({
      exec: async () => [],
    }));
    const repo = new TierListRepository(
      {
        aggregate,
        countDocuments: () => ({ exec: async () => 0 }),
      } as unknown as Model<TierListDocument>,
      {} as never,
    );
    await repo.browse({
      scope: "public",
      leagueRoles: new Map(),
      sort: "uses",
      limit: 10,
      skip: 0,
      ...filter,
    });
    return aggregate.mock.calls[0][0].slice(1, 3);
  }

  it("pins featured or official lists above the chosen sort", async () => {
    const sort = { $sort: { _pinned: -1, useCount: -1, updatedAt: -1 } };
    expect(await stages({ featuredFirst: true })).toEqual([
      { $addFields: { _pinned: { $eq: ["$featured", true] } } },
      sort,
    ]);
    expect(await stages({ officialFirst: true })).toEqual([
      { $addFields: { _pinned: { $eq: ["$official", true] } } },
      sort,
    ]);
    expect((await stages({}))[0]).toEqual({
      $sort: { useCount: -1, updatedAt: -1 },
    });
  });
});

describe("TierListRepository.findById", () => {
  let stored: Stored;
  let reads: { header: number; content: number; full: number };
  let repo: TierListRepository;
  let stateAt: jest.Mock;

  const header = () => ({
    _id: ID,
    id: ID.toString(),
    slug: "spring1",
    name: "Spring",
    createdBy: "auth0|owner",
    owner: { sub: "auth0|owner" },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    settings: { isPublic: false, visibility: stored.visibility },
    version: stored.version,
  });
  const content = () => ({
    pokemon: new Map([
      [
        "pikachu",
        { name: stored.pokemonName, tierId: new Types.ObjectId(tierId("S")) },
      ],
    ]),
    tiers: [{ _id: new Types.ObjectId(tierId("S")), name: "S", cost: 30 }],
    banned: { moves: [], abilities: [] },
  });

  beforeEach(() => {
    stored = { version: 3, visibility: "public", pokemonName: "Pikachu" };
    reads = { header: 0, content: 0, full: 0 };

    const read = (filter: Record<string, unknown>, projection?: object) => {
      if (projection) {
        reads.header++;
        return { exec: async () => header() };
      }
      if (!("_id" in filter)) {
        reads.full++;
        return { exec: async () => ({ ...header(), ...content() }) };
      }
      reads.content++;
      const wanted = "$or" in filter ? undefined : filter.version;
      return {
        select: () => ({
          exec: async () => (wanted === stored.version ? content() : null),
        }),
      };
    };
    const model = {
      findOne: jest.fn(read),
      findById: jest.fn((_id: string, projection?: object) =>
        read({}, projection),
      ),
    } as unknown as Model<TierListDocument>;
    stateAt = jest.fn(async (_id: string, version: number) =>
      version === 2
        ? {
            format: "VGC",
            ruleset: "Paldea Dex",
            tiers: [{ id: tierId("S"), name: "S", cost: 25 }],
            pokemon: { eevee: { name: "Eevee", tierId: tierId("S") } },
            banned: { moves: [], abilities: [] },
          }
        : null,
    );
    repo = new TierListRepository(model, { stateAt } as never);
  });

  const nameOf = async (options?: { fresh?: boolean }) =>
    (await repo.findById("spring1", options)).pokemon.get("pikachu")?.name;

  describe("at a tournament's version", () => {
    const at = (tierListVersion?: number) =>
      repo.findForTournament({ tierListId: ID.toString(), tierListVersion });

    it("returns the saved version, rules and prices included", async () => {
      const list = await at(2);
      expect(list.version).toBe(2);
      expect(list.name).toBe("Spring");
      expect(list.format.name).toBe("VGC");
      expect(list.ruleset.name).toBe("Paldea Dex");
      expect(list.getPokemonCost("eevee")).toBe(25);
      expect(list.hasPokemon("pikachu")).toBe(false);
      await at(2);
      expect(stateAt).toHaveBeenCalledTimes(1);
    });

    it("uses the list itself while that is the version in use", async () => {
      expect((await at(3)).pokemon.get("pikachu")?.name).toBe("Pikachu");
      expect((await at()).version).toBe(3);
      expect(stateAt).not.toHaveBeenCalled();
    });

    it("refuses a missing version instead of showing the latest", async () => {
      await expect(at(1)).rejects.toMatchObject({ code: "LR-TIER-001" });
    });
  });

  it("loads the content once for a version", async () => {
    expect(await nameOf()).toBe("Pikachu");
    expect(await nameOf()).toBe("Pikachu");
    expect(reads).toEqual({ header: 2, content: 1, full: 0 });
  });

  it("finds the same content by slug and by id", async () => {
    await repo.findById("spring1");
    await repo.findById(ID.toString());
    expect(reads.content).toBe(1);
  });

  it("loads again once the version moves", async () => {
    await nameOf();
    stored = { ...stored, version: 4, pokemonName: "Raichu" };
    expect(await nameOf()).toBe("Raichu");
  });

  it("handles a list saved before versions existed", async () => {
    stored.version = undefined;
    expect(await nameOf()).toBe("Pikachu");
    expect((await repo.findById("spring1")).version).toBe(0);
    expect(reads.content).toBe(1);
  });

  it("reads settings every time", async () => {
    expect((await repo.findById("spring1")).visibility).toBe("public");
    stored.visibility = "private";
    expect((await repo.findById("spring1")).visibility).toBe("private");
    expect(reads.content).toBe(1);
  });

  it("is not changed by an edit to a list it handed out", async () => {
    const list = await repo.findById("spring1");
    applyState(list, emptyState());
    expect(list.pokemon.size).toBe(0);
    expect(await nameOf()).toBe("Pikachu");
  });

  it("skips the cache when asked for a fresh copy", async () => {
    await nameOf();
    stored.pokemonName = "Raichu";
    expect(await nameOf({ fresh: true })).toBe("Raichu");
  });

  it("neither uses nor fills the cache inside a transaction", async () => {
    const transactions = new TransactionRunner({
      base: { set: jest.fn() },
      transaction: (work: () => Promise<unknown>) => work(),
    } as unknown as Connection);

    expect(await transactions.run(() => nameOf())).toBe("Pikachu");
    expect(reads).toEqual({ header: 0, content: 0, full: 1 });
    await nameOf();
    expect(reads.content).toBe(1);
  });

  it("reads the whole list when it was saved between the two reads", async () => {
    const read = repo.findDocument.bind(repo);
    jest.spyOn(repo, "findDocument").mockImplementation(async (...args) => {
      const doc = await read(...args);
      if (args[1]) stored = { ...stored, version: 4, pokemonName: "Raichu" };
      return doc;
    });

    const list = await repo.findById("spring1");

    expect(list.version).toBe(4);
    expect(list.pokemon.get("pikachu")?.name).toBe("Raichu");
  });
});

describe("previewOf", () => {
  const RULESET = "Gen9 NatDex";
  const roster = ["pikachu", "garchomp", "bulbasaur", "gyarados", "dragonite"];
  const tier = (cost: number, count: number) => ({
    name: `${cost} pts`,
    cost,
    pokemon: roster.slice(0, count),
  });
  const costs = (tiers: { cost?: number }[]) => tiers.map(({ cost }) => cost);

  it("shows the five priciest tiers", () => {
    const tiers = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((cost) => tier(cost, 4));
    expect(costs(previewOf(tiers, RULESET))).toEqual([9, 8, 7, 6, 5]);
  });

  it("skips only empty tiers", () => {
    const tiers = [tier(20, 1), tier(19, 0), tier(18, 2), tier(17, 5)];
    expect(costs(previewOf(tiers, RULESET))).toEqual([20, 18, 17]);
  });

  it("shows a tier's four highest base stat totals, highest first", () => {
    expect(previewOf([tier(20, 5)], RULESET)[0].pokemon).toEqual([
      { id: "garchomp", name: "Garchomp" },
      { id: "dragonite", name: "Dragonite" },
      { id: "gyarados", name: "Gyarados" },
      { id: "pikachu", name: "Pikachu" },
    ]);
  });
});
