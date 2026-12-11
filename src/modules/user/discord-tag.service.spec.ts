import { DiscordService } from "@modules/discord/discord.service";
import { DiscordTagService } from "./discord-tag.service";
import { PersonNames } from "./user.repository";
import { UserService } from "./user.service";

function person(overrides: Partial<PersonNames> = {}): PersonNames {
  return {
    profileId: "p",
    displayName: "Ash",
    username: "ash",
    discordId: null,
    ...overrides,
  };
}

describe("DiscordTagService", () => {
  function build(people: Record<string, PersonNames>) {
    const users = {
      namesFor: jest.fn(async () => new Map(Object.entries(people))),
    } as unknown as UserService;
    const discord = {
      mention: jest.fn((id?: string) => (id && /^\d{17,20}$/.test(id) ? `<@${id}>` : null)),
    } as unknown as DiscordService;
    return new DiscordTagService(users, discord);
  }

  it("pings an account with Discord connected and names everyone else", async () => {
    const service = build({
      a: person({ discordId: "123456789012345678" }),
      b: person({ displayName: "Misty" }),
    });

    const tags = await service.tagsFor(["a", "b", "gone", null]);

    expect(tags.get("a")).toBe("<@123456789012345678>");
    expect(tags.get("b")).toBe("Misty");
    expect(tags.get("gone")).toBe("Deleted Account");
    expect(tags.size).toBe(3);
  });

  it("never falls back to the sign-in name", async () => {
    const service = build({ a: person({ displayName: null, username: "Real Name" }) });

    expect((await service.tagsFor(["a"])).get("a")).toBe("");
    expect(await service.tagOf("a")).toBeNull();
  });

  it("answers null without an account", async () => {
    expect(await build({}).tagOf(undefined)).toBeNull();
  });
});
