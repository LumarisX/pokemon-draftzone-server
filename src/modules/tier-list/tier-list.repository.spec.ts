import { TransactionRunner } from "@core/database/transaction-runner";
import { Connection, Model, Types } from "mongoose";
import { TierListRepository } from "./tier-list.repository";
import { TierListDocument } from "./tier-list.schema";
import { applyState, emptyState } from "./tier-list.state";
import { tierId } from "./tier-list.test-ids";

const ID = new Types.ObjectId();

type Stored = {
  version?: number;
  visibility: string;
  pokemonName: string;
};

describe("TierListRepository.findById", () => {
  let stored: Stored;
  let reads: { header: number; content: number; full: number };
  let repo: TierListRepository;

  const header = () => ({
    _id: ID,
    id: ID.toString(),
    slug: "spring1",
    name: "Spring",
    createdBy: "auth0|owner",
    owner: { kind: "user", sub: "auth0|owner" },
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
    repo = new TierListRepository(model);
  });

  const nameOf = async (options?: { fresh?: boolean }) =>
    (await repo.findById("spring1", options)).pokemon.get("pikachu")?.name;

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
