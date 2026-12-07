import { ErrorCodes } from "@core/pdz-error-codes";
import { Types } from "mongoose";
import { User } from "./user.domain";
import { UserMapper } from "./user.mapper";
import { UserRepository } from "./user.repository";

const ACCOUNT = "65f0c0ffee0000000000abcd";

function execResult<T>(value: T) {
  return { exec: jest.fn().mockResolvedValue(value) };
}

function execFailure(error: unknown) {
  return { exec: jest.fn().mockRejectedValue(error) };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(ACCOUNT),
    auth0Sub: "oauth2|discord|42",
    username: "Ash",
    displayName: "Ash",
    joined: new Date("2026-01-01"),
    lastLogin: new Date("2026-02-01"),
    lastCheckedAdsAt: new Date(0),
    roles: [],
    settings: {},
    ...overrides,
  };
}

describe("UserRepository account ids", () => {
  let userModel: { findOne: jest.Mock; findOneAndUpdate: jest.Mock; find: jest.Mock };
  let repo: UserRepository;

  const byId = { _id: new Types.ObjectId(ACCOUNT) };

  beforeEach(() => {
    userModel = { findOne: jest.fn(), findOneAndUpdate: jest.fn(), find: jest.fn() };
    repo = new UserRepository(userModel as any);
  });

  it("looks the caller up by account id", async () => {
    userModel.findOne.mockReturnValue(execResult(row()));

    const user = await repo.getUserBySub(ACCOUNT);

    expect(userModel.findOne).toHaveBeenCalledWith(byId);
    expect(user.sub).toBe(ACCOUNT);
    expect(user.signIn).toBe("oauth2|discord|42");
  });

  it("filters settings and profile writes by account id", async () => {
    userModel.findOneAndUpdate.mockReturnValue(execResult(row()));

    await repo.updateSettings(ACCOUNT, { theme: "dark" });
    await repo.applyChanges(ACCOUNT, { set: { privateProfile: true } });

    expect(userModel.findOneAndUpdate.mock.calls[0][0]).toEqual(byId);
    expect(userModel.findOneAndUpdate.mock.calls[1][0]).toEqual(byId);
  });

  it.each(["google-oauth2|1", "not-an-id", "", "65f0c0ffee0000000000abc"])(
    "treats %p as not found without touching the database",
    async (bad) => {
      await expect(repo.getUserBySub(bad)).rejects.toMatchObject({
        code: ErrorCodes.USER.NOT_FOUND.code,
      });
      await expect(repo.updateSettings(bad, {})).rejects.toMatchObject({
        code: ErrorCodes.USER.NOT_FOUND.code,
      });
      await expect(repo.applyChanges(bad, { set: { a: 1 } })).rejects.toMatchObject({
        code: ErrorCodes.USER.NOT_FOUND.code,
      });
      expect(await repo.findManyBySubs([bad])).toEqual([]);
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(userModel.find).not.toHaveBeenCalled();
    },
  );

  it("never creates a row from an account id", async () => {
    userModel.findOne.mockReturnValue(execResult(null));

    await expect(repo.getUserBySub(ACCOUNT)).rejects.toMatchObject({
      code: ErrorCodes.USER.NOT_FOUND.code,
    });
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("returns the owner's account id for a profile id", async () => {
    userModel.findOne.mockReturnValue(execResult(row()));

    expect(await repo.profileOwnerSub(ACCOUNT)).toBe(ACCOUNT);
    expect(userModel.findOne).toHaveBeenCalledWith(byId, { _id: 1 });
  });

  it("returns null when no row has the profile id or it is not an ObjectId", async () => {
    userModel.findOne.mockReturnValue(execResult(null));

    expect(await repo.profileOwnerSub(ACCOUNT)).toBeNull();
    expect(await repo.profileOwnerSub("ash")).toBeNull();
    expect(userModel.findOne).toHaveBeenCalledTimes(1);
  });

  it("builds a public card by profile id", async () => {
    userModel.findOne.mockReturnValue(execResult(row({ privateProfile: true })));

    expect(await repo.findPublicCardById(ACCOUNT)).toEqual({
      accountId: ACCOUNT,
      profileId: ACCOUNT,
      displayName: "Ash",
      username: "Ash",
      joined: new Date("2026-01-01"),
      privateProfile: true,
    });
  });

  it("leaves out accounts with a scheduled deletion when building a public card", async () => {
    userModel.findOne.mockReturnValue(execResult(null));

    expect(await repo.findPublicCardById(ACCOUNT)).toBeNull();

    expect(userModel.findOne.mock.calls[0][0]).toEqual({
      ...byId,
      deletion: { $exists: false },
    });
  });

  it("flags names of accounts with a scheduled deletion", async () => {
    userModel.find.mockReturnValue(
      execResult([
        row({ deletion: { requestedAt: new Date(), scheduledFor: new Date() } }),
      ]),
    );

    const names = await repo.findNamesByAccounts([ACCOUNT]);

    expect([...names.values()][0].deletionScheduled).toBe(true);
  });

  it("answers null for a public card with a malformed or unknown profile id", async () => {
    userModel.findOne.mockReturnValue(execResult(null));

    expect(await repo.findPublicCardById("ash")).toBeNull();
    expect(await repo.findPublicCardById(ACCOUNT.slice(1))).toBeNull();
    expect(userModel.findOne).not.toHaveBeenCalled();
    expect(await repo.findPublicCardById(ACCOUNT)).toBeNull();
  });

  it("finds an account record by profile id", async () => {
    userModel.findOne.mockReturnValue(execResult(row()));

    const record = await repo.findAccountByProfileId(ACCOUNT);

    expect(record).toMatchObject({
      accountId: ACCOUNT,
      profileId: ACCOUNT,
      signIn: "oauth2|discord|42",
      displayName: "Ash",
    });
    expect(record).not.toHaveProperty("handle");
    expect(await repo.findAccountByProfileId("nope")).toBeNull();
  });

  it("looks several accounts up by account id", async () => {
    userModel.find.mockReturnValue(execResult([]));

    await repo.findManyBySubs([ACCOUNT]);

    expect(userModel.find).toHaveBeenCalledWith(
      { _id: { $in: [new Types.ObjectId(ACCOUNT)] } },
      { auth0Sub: 1, username: 1, displayName: 1, deletion: 1, discord: 1 },
    );
  });

  it("maps names by account id", async () => {
    userModel.find.mockReturnValue(
      execResult([
        row(),
        row({
          _id: new Types.ObjectId("65f0c0ffee0000000000abce"),
          auth0Sub: "google-oauth2|7",
          username: undefined,
          displayName: undefined,
        }),
      ]),
    );

    const names = await repo.findNamesByAccounts([ACCOUNT]);

    expect(names.get(ACCOUNT)).toEqual({
      profileId: ACCOUNT,
      displayName: "Ash",
      username: "Ash",
      discordId: null,
      deletionScheduled: false,
    });
    expect(names.get("65f0c0ffee0000000000abce")).toEqual({
      profileId: "65f0c0ffee0000000000abce",
      displayName: null,
      username: null,
      discordId: null,
      deletionScheduled: false,
    });
  });

  it("prefers a connected Discord account over the sign-in", async () => {
    userModel.find.mockReturnValue(
      execResult([
        row({
          auth0Sub: "google-oauth2|7",
          discord: { id: "1234", username: "ash" },
        }),
      ]),
    );

    const names = await repo.findNamesByAccounts([ACCOUNT]);

    expect(names.get(ACCOUNT)?.discordId).toBe("1234");
  });

  it("reads the Discord id of a Discord sign-in", async () => {
    userModel.find.mockReturnValue(
      execResult([row({ auth0Sub: "oauth2|discord|123456789012345678" })]),
    );

    const names = await repo.findNamesByAccounts([ACCOUNT]);

    expect(names.get(ACCOUNT)?.discordId).toBe("123456789012345678");
  });

  it("always upserts the webhook row by auth0Sub", async () => {
    userModel.findOneAndUpdate.mockReturnValue(execResult(row()));

    await repo.updateUser(
      new User({
        sub: "oauth2|discord|42",
        signIn: "oauth2|discord|42",
        joined: new Date(),
        lastLogin: new Date(),
      }),
    );

    expect(userModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
      auth0Sub: { $eq: "oauth2|discord|42" },
    });
  });

  describe("resolveAccountId", () => {
    it("returns the id of an existing row without writing", async () => {
      userModel.findOne.mockReturnValue(execResult({ _id: new Types.ObjectId(ACCOUNT) }));

      expect(await repo.resolveAccountId("google-oauth2|1", new Date())).toBe(ACCOUNT);
      expect(userModel.findOne).toHaveBeenCalledWith(
        { auth0Sub: { $eq: "google-oauth2|1" } },
        { _id: 1 },
      );
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it("creates a missing row with the standard defaults", async () => {
      const now = new Date("2026-05-05");
      userModel.findOne.mockReturnValue(execResult(null));
      userModel.findOneAndUpdate.mockReturnValue(execResult(row()));

      expect(await repo.resolveAccountId("google-oauth2|1", now)).toBe(ACCOUNT);

      const [filter, update, options] = userModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ auth0Sub: { $eq: "google-oauth2|1" } });
      expect(update).toEqual({
        $setOnInsert: {
          joined: now,
          lastLogin: now,
          lastCheckedAdsAt: new Date(0),
          settings: {},
          roles: [],
        },
      });
      expect(options).toMatchObject({ upsert: true });
    });

    it("counts a Discord sign-in as holding its Discord before it is backfilled", async () => {
      userModel.findOne.mockReturnValue(
        execResult({ _id: new Types.ObjectId(ACCOUNT), auth0Sub: "oauth2|discord|42" }),
      );

      expect(await repo.findDiscordHolder("42")).toEqual({
        accountId: ACCOUNT,
        signIn: "oauth2|discord|42",
      });
      expect(userModel.findOne).toHaveBeenCalledWith(
        {
          $or: [
            { "discord.id": { $eq: "42" } },
            { auth0Sub: { $eq: "oauth2|discord|42" } },
          ],
        },
        { auth0Sub: 1 },
      );
    });

    it("retries once when the webhook creates the row first", async () => {
      userModel.findOne.mockReturnValue(execResult(null));
      userModel.findOneAndUpdate
        .mockReturnValueOnce(execFailure({ code: 11000 }))
        .mockReturnValueOnce(execResult(row()));

      expect(await repo.resolveAccountId("google-oauth2|1", new Date())).toBe(ACCOUNT);
      expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    });
  });
});

describe("client payload", () => {
  it("carries the account id as sub and the row id as profileId, never the sign-in", () => {
    const user = UserMapper.fromDatabase(row() as any);

    expect(user.sub).toBe(ACCOUNT);
    const payload = UserMapper.toClientPayload(user);

    expect(payload.sub).toBe(ACCOUNT);
    expect(payload.profileId).toBe(ACCOUNT);
    expect(payload).not.toHaveProperty("signIn");
  });
});

describe("UserRepository.searchAccounts", () => {
  function setup(docs: unknown[]) {
    const chain = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(docs),
    };
    const userModel = { find: jest.fn(() => chain) };
    const repo = new UserRepository(userModel as any);
    return { repo, userModel, chain };
  }

  it("matches names and discord usernames as literal text, most recent first", async () => {
    const { repo, userModel, chain } = setup([]);

    await repo.searchAccounts("a.b*", 10);

    const pattern = { $regex: "a\\.b\\*", $options: "i" };
    expect(userModel.find).toHaveBeenCalledWith(
      {
        $or: [
          { displayName: pattern },
          { username: pattern },
          { "discord.username": pattern },
        ],
      },
      { displayName: 1, discord: 1, joined: 1, lastLogin: 1 },
    );
    expect(chain.sort).toHaveBeenCalledWith({ lastLogin: -1 });
    expect(chain.limit).toHaveBeenCalledWith(10);
  });

  it("returns profile ids and names but never the sign-in", async () => {
    const { repo } = setup([
      row({ discord: { id: "1", username: "ashk" } }),
      row({ displayName: undefined }),
    ]);

    const matches = await repo.searchAccounts("ash", 10);

    expect(matches).toEqual([
      {
        profileId: ACCOUNT,
        displayName: "Ash",
        discordUsername: "ashk",
        joined: new Date("2026-01-01"),
        lastLogin: new Date("2026-02-01"),
      },
      {
        profileId: ACCOUNT,
        displayName: null,
        discordUsername: null,
        joined: new Date("2026-01-01"),
        lastLogin: new Date("2026-02-01"),
      },
    ]);
    expect(JSON.stringify(matches)).not.toContain("oauth2|discord|42");
  });
});
