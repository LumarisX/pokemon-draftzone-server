import { AppCacheService } from "@core/cache/app-cache.service";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { ConfigService } from "@nestjs/config";
import { createCache } from "cache-manager";
import { PermissionFlagsBits } from "discord.js";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import {
  BOT_PERMISSIONS,
  BOT_SCOPES,
  TournamentDiscordService,
} from "./tournament-discord.service";

const OWNER = "auth0|owner";
const GUILD_ID = "111111111111111111";
const INSTALLER_ID = "333333333333333333";
const CONFIG: Record<string, string> = {
  DISCORD_CLIENT_ID: "client-1",
  DISCORD_CLIENT_SECRET: "secret-1",
  DISCORD_OAUTH_REDIRECT_URI: "http://localhost:4200/settings/discord",
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as unknown as Response;
}

function tournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tournament-1",
    slug: "spring-cup",
    owner: OWNER,
    staff: [],
    completed: false,
    ...overrides,
  };
}

describe("TournamentDiscordService", () => {
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let config: Record<string, string>;
  let service: TournamentDiscordService;
  let fetchMock: jest.Mock;
  const realFetch = global.fetch;

  function stateFrom(url: string): string {
    return new URL(url).searchParams.get("state") as string;
  }

  function discordReplies(guild: unknown = { id: GUILD_ID, name: "Kanto League" }) {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", guild }))
      .mockResolvedValueOnce(jsonResponse({ id: INSTALLER_ID }));
  }

  beforeEach(() => {
    config = { ...CONFIG };
    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament()),
      findById: jest.fn().mockResolvedValue(tournament()),
      linkDiscordServer: jest.fn().mockResolvedValue(undefined),
      clearDiscordTargets: jest.fn().mockResolvedValue(undefined),
      unlinkDiscord: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    draftRepo = {
      clearChannelsByTournament: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DraftRepository>;
    service = new TournamentDiscordService(
      tournamentRepo,
      draftRepo,
      new AppCacheService(createCache()),
      { get: (key: string) => config[key] } as unknown as ConfigService,
    );
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  describe("startServerLink", () => {
    it("builds a guild install that returns to the app with a fresh state", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      const params = new URL(url).searchParams;

      expect(url.startsWith("https://discord.com/oauth2/authorize?")).toBe(true);
      expect(params.get("client_id")).toBe("client-1");
      expect(params.get("scope")).toBe(BOT_SCOPES);
      expect(params.get("permissions")).toBe(BOT_PERMISSIONS.toString());
      expect(params.get("integration_type")).toBe("0");
      expect(params.get("response_type")).toBe("code");
      expect(params.get("redirect_uri")).toBe(CONFIG.DISCORD_OAUTH_REDIRECT_URI);
      expect(params.get("state")).toMatch(/^[\w-]{32}$/);
    });

    it("asks for the bot's permissions and nothing moderator-level besides Manage Roles", () => {
      expect(BOT_PERMISSIONS & PermissionFlagsBits.ManageRoles).toBe(
        PermissionFlagsBits.ManageRoles,
      );
      expect(BOT_PERMISSIONS & PermissionFlagsBits.Administrator).toBe(0n);
      expect(BOT_PERMISSIONS & PermissionFlagsBits.ManageChannels).toBe(0n);
      expect(BOT_PERMISSIONS & PermissionFlagsBits.MentionEveryone).toBe(0n);
    });

    it("refuses a non-organizer", async () => {
      await expect(
        service.startServerLink("league", "spring-cup", "auth0|stranger"),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    });

    it("reports Discord as unavailable when it isn't configured", async () => {
      delete config.DISCORD_CLIENT_SECRET;

      await expect(
        service.startServerLink("league", "spring-cup", OWNER),
      ).rejects.toMatchObject({ code: ErrorCodes.USER.DISCORD_NOT_CONFIGURED.code });
    });
  });

  describe("completeServerLink", () => {
    it("links the server Discord reports, not one the browser names", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      discordReplies();

      const result = await service.completeServerLink(OWNER, "code-1", stateFrom(url));

      expect(result).toEqual({ guildId: GUILD_ID, guildName: "Kanto League" });
      expect(tournamentRepo.linkDiscordServer).toHaveBeenCalledWith("tournament-1", {
        guildId: GUILD_ID,
        guildName: "Kanto League",
        linkedBy: INSTALLER_ID,
      });
      const body = new URLSearchParams(fetchMock.mock.calls[0][1].body);
      expect(body.get("code")).toBe("code-1");
      expect(body.get("redirect_uri")).toBe(CONFIG.DISCORD_OAUTH_REDIRECT_URI);
    });

    it("uses a state once", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      discordReplies();
      await service.completeServerLink(OWNER, "code-1", stateFrom(url));

      await expect(
        service.completeServerLink(OWNER, "code-1", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.USER.DISCORD_STATE_INVALID.code });
    });

    it("refuses a state started by someone else", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);

      await expect(
        service.completeServerLink("auth0|other-organizer", "code-1", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.USER.DISCORD_STATE_INVALID.code });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("refuses someone who stopped being an organizer before returning", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      tournamentRepo.findById.mockResolvedValue(
        tournament({ owner: "auth0|new-owner" }) as never,
      );

      await expect(
        service.completeServerLink(OWNER, "code-1", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
      expect(tournamentRepo.linkDiscordServer).not.toHaveBeenCalled();
    });

    it("refuses a tournament completed in the meantime", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      tournamentRepo.findById.mockResolvedValue(
        tournament({ completed: true }) as never,
      );

      await expect(
        service.completeServerLink(OWNER, "code-1", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COMPLETED.code });
    });

    it("fails when Discord rejects the code", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      fetchMock.mockResolvedValueOnce(jsonResponse({}, false, 400));

      await expect(
        service.completeServerLink(OWNER, "bad", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.USER.DISCORD_EXCHANGE_FAILED.code });
      expect(tournamentRepo.linkDiscordServer).not.toHaveBeenCalled();
    });

    it("fails when Discord's reply names no server", async () => {
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      discordReplies(null);

      await expect(
        service.completeServerLink(OWNER, "code-1", stateFrom(url)),
      ).rejects.toMatchObject({ code: ErrorCodes.USER.DISCORD_EXCHANGE_FAILED.code });
      expect(tournamentRepo.linkDiscordServer).not.toHaveBeenCalled();
    });

    it("clears the old server's role and channels when a different server is linked", async () => {
      tournamentRepo.linkDiscordServer.mockResolvedValue("222222222222222222");
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      discordReplies();

      await service.completeServerLink(OWNER, "code-1", stateFrom(url));

      expect(tournamentRepo.clearDiscordTargets).toHaveBeenCalledWith("tournament-1");
      expect(draftRepo.clearChannelsByTournament).toHaveBeenCalledWith("tournament-1");
    });

    it("keeps the role and channels when the same server is linked again", async () => {
      tournamentRepo.linkDiscordServer.mockResolvedValue(GUILD_ID);
      const { url } = await service.startServerLink("league", "spring-cup", OWNER);
      discordReplies();

      await service.completeServerLink(OWNER, "code-1", stateFrom(url));

      expect(tournamentRepo.clearDiscordTargets).not.toHaveBeenCalled();
      expect(draftRepo.clearChannelsByTournament).not.toHaveBeenCalled();
    });
  });

  describe("unlink", () => {
    it("clears the server link and every pool's channel", async () => {
      await service.unlink("league", "spring-cup", OWNER);

      expect(tournamentRepo.unlinkDiscord).toHaveBeenCalledWith("tournament-1");
      expect(draftRepo.clearChannelsByTournament).toHaveBeenCalledWith(
        "tournament-1",
      );
    });

    it("refuses a non-organizer", async () => {
      await expect(
        service.unlink("league", "spring-cup", "auth0|stranger"),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
      expect(tournamentRepo.unlinkDiscord).not.toHaveBeenCalled();
    });
  });
});
