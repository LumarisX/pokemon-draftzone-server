import { ConfigService } from "@nestjs/config";
import { ChannelType, PermissionFlagsBits, type Client } from "discord.js";
import { DiscordService } from "./discord.service";

const GUILD_ID = "guild-1";
const ROLE_ID = "role-1";

function buildMember(overrides: {
  id: string;
  username?: string;
  globalName?: string | null;
  displayName?: string;
  tag?: string;
  roleIds?: string[];
}) {
  const roleIds = overrides.roleIds ?? [];
  return {
    id: overrides.id,
    displayName: overrides.displayName,
    user: {
      username: overrides.username,
      globalName: overrides.globalName ?? null,
      tag: overrides.tag,
    },
    roles: {
      cache: {
        has: (id: string) => roleIds.includes(id),
        keys: () => roleIds[Symbol.iterator](),
      },
      add: jest.fn(),
    },
  } as any;
}

function buildRole(
  overrides: {
    id?: string;
    managed?: boolean;
    position?: number;
    permissions?: bigint[];
  } = {},
) {
  const permissions = overrides.permissions ?? [];
  return {
    id: overrides.id ?? ROLE_ID,
    managed: overrides.managed ?? false,
    position: overrides.position ?? 1,
    permissions: { has: (flag: bigint) => permissions.includes(flag) },
  };
}

function buildGuild(
  members: ReturnType<typeof buildMember>[],
  roles: ReturnType<typeof buildRole>[] = [buildRole()],
) {
  const cache = {
    find: (predicate: (m: any) => boolean) => members.find(predicate),
  };
  return {
    id: GUILD_ID,
    roles: {
      fetch: jest.fn(async (id: string) => roles.find((role) => role.id === id) ?? null),
    },
    members: {
      fetchMe: jest.fn().mockResolvedValue({ roles: { highest: { position: 10 } } }),
      cache,
      fetch: jest.fn((arg?: { query: string; limit: number } | { user: string[] } | string) => {
        if (arg && typeof arg !== "string" && "user" in arg)
          return Promise.resolve(
            new Map(
              members
                .filter((m) => arg.user.includes(m.id))
                .map((m) => [m.id, m]),
            ),
          );
        if (typeof arg === "string") {
          const member = members.find((m) => m.id === arg);
          return member
            ? Promise.resolve(member)
            : Promise.reject(new Error("not found"));
        }
        if (arg && "query" in arg) {
          const matches = members.filter((m) =>
            m.user.username?.toLowerCase().includes(arg.query.toLowerCase()),
          );
          return Promise.resolve({
            find: (predicate: (m: any) => boolean) => matches.find(predicate),
          });
        }
        return Promise.resolve({
          values: () => members[Symbol.iterator](),
        });
      }),
    },
  };
}

function buildConfigService(values: Record<string, string | undefined>) {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

async function buildEnabledService(
  members: ReturnType<typeof buildMember>[],
  roles?: ReturnType<typeof buildRole>[],
) {
  const guild = buildGuild(members, roles);
  const client = {
    login: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    isReady: jest.fn().mockReturnValue(true),
    guilds: { fetch: jest.fn().mockResolvedValue(guild) },
    channels: { fetch: jest.fn() },
    on: jest.fn(),
    once: jest.fn(),
  } as unknown as jest.Mocked<Client>;

  const service = new DiscordService(
    client,
    buildConfigService({ DISCORD_TOKEN: "token-123" }),
  );
  await service.onModuleInit();
  return { service, client, guild };
}

describe("DiscordService", () => {
  describe("onModuleInit", () => {
    it("stays disabled when DISCORD_TOKEN is missing", async () => {
      const client = {
        login: jest.fn(),
        isReady: jest.fn().mockReturnValue(false),
      } as unknown as jest.Mocked<Client>;
      const service = new DiscordService(client, buildConfigService({}));

      await service.onModuleInit();

      expect(client.login).not.toHaveBeenCalled();
      expect(service.isEnabled()).toBe(false);
    });

    it("stays disabled when DISCORD_DISABLED is 'true'", async () => {
      const client = {
        login: jest.fn(),
        isReady: jest.fn().mockReturnValue(false),
      } as unknown as jest.Mocked<Client>;
      const service = new DiscordService(
        client,
        buildConfigService({
          DISCORD_TOKEN: "token-123",
          DISCORD_DISABLED: "true",
        }),
      );

      await service.onModuleInit();

      expect(client.login).not.toHaveBeenCalled();
      expect(service.isEnabled()).toBe(false);
    });

    it("logs in and becomes enabled when a token is configured", async () => {
      const { service, client } = await buildEnabledService([]);

      expect(client.login).toHaveBeenCalledWith("token-123");
      expect(service.isEnabled()).toBe(true);
    });

    it("stays disabled when login rejects", async () => {
      const client = {
        login: jest.fn().mockRejectedValue(new Error("invalid token")),
        isReady: jest.fn().mockReturnValue(false),
      } as unknown as jest.Mocked<Client>;
      const service = new DiscordService(
        client,
        buildConfigService({ DISCORD_TOKEN: "bad-token" }),
      );

      await service.onModuleInit();

      expect(service.isEnabled()).toBe(false);
    });
  });

  describe("when disabled", () => {
    it("findMember/grantRole/sendMessage are no-ops", async () => {
      const client = {
        login: jest.fn(),
        isReady: jest.fn().mockReturnValue(false),
      } as unknown as jest.Mocked<Client>;
      const service = new DiscordService(client, buildConfigService({}));
      await service.onModuleInit();

      await expect(service.findMember(GUILD_ID, "ash")).resolves.toBeNull();
      await expect(
        service.grantRole(GUILD_ID, "member-1", ROLE_ID),
      ).resolves.toBe(false);
      await expect(
        service.sendMessage("channel-1", { content: "hi" }),
      ).resolves.toBe(false);
    });
  });

  describe("findMember", () => {
    it("finds a member by id with their role ids", async () => {
      const member = buildMember({
        id: "123456789012345678",
        username: "ashk",
        roleIds: ["role-1"],
      });
      const { service } = await buildEnabledService([member]);

      await expect(
        service.findMember(GUILD_ID, "123456789012345678"),
      ).resolves.toEqual({ id: "123456789012345678", roleIds: ["role-1"] });
    });

    it("returns null for an id that is not in the server", async () => {
      const { service } = await buildEnabledService([
        buildMember({ id: "123456789012345678", username: "someone-else" }),
      ]);

      await expect(
        service.findMember(GUILD_ID, "223456789012345678"),
      ).resolves.toBeNull();
    });

    it("never looks a member up by name", async () => {
      const { service, guild } = await buildEnabledService([
        buildMember({ id: "123456789012345678", username: "ashk" }),
      ]);

      await expect(service.findMember(GUILD_ID, "ashk")).resolves.toBeNull();
      await expect(service.findMember(GUILD_ID, undefined)).resolves.toBeNull();
      expect(guild.members.fetch).not.toHaveBeenCalled();
    });
  });

  describe("findMembers", () => {
    const id = (index: number) => `${123456789012345678n + BigInt(index)}`;

    it("asks for everyone in one request and leaves out who is absent", async () => {
      const { service, guild } = await buildEnabledService([
        buildMember({ id: id(1), roleIds: ["role-1"] }),
      ]);

      const found = await service.findMembers(GUILD_ID, [
        id(1),
        id(1),
        id(2),
        "ashk",
        undefined,
      ]);

      expect([...found!]).toEqual([[id(1), { id: id(1), roleIds: ["role-1"] }]]);
      expect(guild.members.fetch).toHaveBeenCalledTimes(1);
      expect(guild.members.fetch).toHaveBeenCalledWith(
        expect.objectContaining({ user: [id(1), id(2)] }),
      );
    });

    it("splits more than 100 people into batches", async () => {
      const ids = Array.from({ length: 150 }, (_, index) => id(index));
      const { service, guild } = await buildEnabledService(
        ids.map((member) => buildMember({ id: member })),
      );

      expect((await service.findMembers(GUILD_ID, ids))?.size).toBe(150);
      expect(guild.members.fetch).toHaveBeenCalledTimes(2);
    });

    it("asks nothing for nobody, and answers null when Discord fails", async () => {
      const { service, guild } = await buildEnabledService([]);

      expect((await service.findMembers(GUILD_ID, [undefined]))?.size).toBe(0);
      expect(guild.members.fetch).not.toHaveBeenCalled();

      guild.members.fetch.mockRejectedValueOnce(new Error("timeout"));
      expect(await service.findMembers(GUILD_ID, [id(1)])).toBeNull();
    });
  });

  describe("mention", () => {
    it("turns an id into a mention and needs no lookup", async () => {
      const { service, guild } = await buildEnabledService([]);

      expect(service.mention("123456789012345678")).toBe("<@123456789012345678>");
      expect(guild.members.fetch).not.toHaveBeenCalled();
    });

    it("returns null without an id or with a name", async () => {
      const { service } = await buildEnabledService([]);

      expect(service.mention(undefined)).toBeNull();
      expect(service.mention("ashk")).toBeNull();
    });
  });

  describe("grantRole", () => {
    it("adds the role when the member doesn't already have it", async () => {
      const member = buildMember({
        id: "member-1",
        username: "ashk",
        roleIds: [],
      });
      const { service, guild } = await buildEnabledService([member]);
      (guild.members.fetch as jest.Mock).mockResolvedValueOnce(member);

      const result = await service.grantRole(GUILD_ID, "member-1", ROLE_ID);

      expect(result).toBe(true);
      expect(member.roles.add).toHaveBeenCalledWith(ROLE_ID);
    });

    it("is a no-op when the member already has the role", async () => {
      const member = buildMember({
        id: "member-1",
        username: "ashk",
        roleIds: [ROLE_ID],
      });
      const { service, guild } = await buildEnabledService([member]);
      (guild.members.fetch as jest.Mock).mockResolvedValueOnce(member);

      const result = await service.grantRole(GUILD_ID, "member-1", ROLE_ID);

      expect(result).toBe(true);
      expect(member.roles.add).not.toHaveBeenCalled();
    });

    it.each([
      ["a role with admin permissions", buildRole({ permissions: [PermissionFlagsBits.Administrator] })],
      ["a role that can manage roles", buildRole({ permissions: [PermissionFlagsBits.ManageRoles] })],
      ["an integration-managed role", buildRole({ managed: true })],
      ["the @everyone role", buildRole({ id: GUILD_ID })],
      ["a role above the bot", buildRole({ position: 10 })],
    ])("refuses %s", async (_label, role) => {
      const member = buildMember({ id: "member-1", roleIds: [] });
      const { service } = await buildEnabledService([member], [role]);

      const result = await service.grantRole(GUILD_ID, "member-1", role.id);

      expect(result).toBe(false);
      expect(member.roles.add).not.toHaveBeenCalled();
    });
  });

  describe("findTargetProblems", () => {
    it("accepts a plain role and a channel in the configured server", async () => {
      const { service, client } = await buildEnabledService([]);
      (client.channels.fetch as jest.Mock).mockResolvedValue({ guildId: GUILD_ID });

      await expect(
        service.findTargetProblems({
          guildId: GUILD_ID,
          roleId: ROLE_ID,
          channelIds: ["channel-1"],
        }),
      ).resolves.toEqual([]);
    });

    it("rejects a channel from another server", async () => {
      const { service, client } = await buildEnabledService([]);
      (client.channels.fetch as jest.Mock).mockResolvedValue({ guildId: "other-guild" });

      const problems = await service.findTargetProblems({
        guildId: GUILD_ID,
        channelIds: ["channel-1"],
      });

      expect(problems).toEqual([
        "Channel channel-1 is not in that Discord server.",
      ]);
    });

    it("rejects a privileged role", async () => {
      const { service } = await buildEnabledService(
        [],
        [buildRole({ permissions: [PermissionFlagsBits.BanMembers] })],
      );

      const problems = await service.findTargetProblems({
        guildId: GUILD_ID,
        roleId: ROLE_ID,
      });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("moderator or admin permissions");
    });

    it("rejects a server the bot is not in", async () => {
      const { service, client } = await buildEnabledService([]);
      (client.guilds.fetch as jest.Mock).mockRejectedValue(new Error("Unknown Guild"));

      await expect(
        service.findTargetProblems({ guildId: "elsewhere" }),
      ).resolves.toEqual(["The DraftZone bot is not in that Discord server."]);
    });

    it("requires a server before a role or channel", async () => {
      const { service } = await buildEnabledService([]);

      await expect(
        service.findTargetProblems({ channelIds: ["channel-1"] }),
      ).resolves.toEqual([
        "Set the Discord server before choosing a role or channel.",
      ]);
    });
  });

  describe("listTargets", () => {
    function buildChannel(overrides: {
      id: string;
      name: string;
      type?: ChannelType;
      position?: number;
      parent?: { name: string; rawPosition: number } | null;
      permissions?: bigint[];
    }) {
      const permissions = overrides.permissions ?? [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
      ];
      return {
        id: overrides.id,
        name: overrides.name,
        type: overrides.type ?? ChannelType.GuildText,
        rawPosition: overrides.position ?? 0,
        parent: overrides.parent ?? null,
        permissionsFor: () => ({
          has: (flag: bigint) => permissions.includes(flag),
        }),
      };
    }

    async function serviceWith(
      channels: ReturnType<typeof buildChannel>[],
      roles: (ReturnType<typeof buildRole> & { name?: string })[],
    ) {
      const built = await buildEnabledService([]);
      Object.assign(built.guild, {
        channels: {
          fetch: jest
            .fn()
            .mockResolvedValue(new Map(channels.map((c) => [c.id, c]))),
        },
      });
      built.guild.roles.fetch = jest
        .fn()
        .mockResolvedValue(new Map(roles.map((r) => [r.id, r])));
      return built.service;
    }

    it("lists text channels the bot can see, in category order", async () => {
      const league = { name: "League", rawPosition: 1 };
      const service = await serviceWith(
        [
          buildChannel({ id: "c-picks", name: "picks", parent: league, position: 2 }),
          buildChannel({ id: "c-general", name: "general", position: 0 }),
          buildChannel({ id: "c-signups", name: "sign-ups", parent: league, position: 1 }),
          buildChannel({ id: "c-voice", name: "Voice", type: ChannelType.GuildVoice }),
          buildChannel({ id: "c-hidden", name: "staff", permissions: [] }),
          buildChannel({
            id: "c-readonly",
            name: "rules",
            permissions: [PermissionFlagsBits.ViewChannel],
            position: 1,
          }),
        ],
        [],
      );

      const targets = await service.listTargets(GUILD_ID);

      expect(targets?.channels).toEqual([
        { id: "c-general", name: "general", category: null, canPost: true },
        { id: "c-readonly", name: "rules", category: null, canPost: false },
        { id: "c-signups", name: "sign-ups", category: "League", canPost: true },
        { id: "c-picks", name: "picks", category: "League", canPost: true },
      ]);
    });

    it("lists roles top-down and says why a role can't be granted", async () => {
      const service = await serviceWith(
        [],
        [
          { ...buildRole({ id: GUILD_ID, position: 0 }), name: "@everyone" },
          { ...buildRole({ id: "r-coach", position: 2 }), name: "Coach" },
          { ...buildRole({ id: "r-bot", managed: true, position: 9 }), name: "DraftZone" },
          { ...buildRole({ id: "r-owner", position: 12 }), name: "Owner" },
          {
            ...buildRole({
              id: "r-mod",
              position: 5,
              permissions: [PermissionFlagsBits.KickMembers],
            }),
            name: "Mod",
          },
        ],
      );

      const targets = await service.listTargets(GUILD_ID);

      expect(targets?.roles).toEqual([
        { id: "r-owner", name: "Owner", blocked: "position" },
        { id: "r-mod", name: "Mod", blocked: "permissions" },
        { id: "r-coach", name: "Coach", blocked: null },
      ]);
    });

    it("returns null when the bot can't reach the server", async () => {
      const { service, client } = await buildEnabledService([]);
      (client.guilds.fetch as jest.Mock).mockRejectedValue(new Error("Unknown Guild"));

      await expect(service.listTargets(GUILD_ID)).resolves.toBeNull();
    });
  });
});
