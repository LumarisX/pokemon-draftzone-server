import { AppCacheService } from "@core/cache/app-cache.service";
import { CacheKeys } from "@core/cache/cache-keys";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  DiscordGuildTargets,
  DiscordService,
} from "@modules/discord/discord.service";
import { DraftRepository } from "@modules/draft/draft.repository";
import { assertCan } from "@modules/tournament/tournament-policy";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "crypto";
import { PermissionFlagsBits } from "discord.js";
import { DiscordChannelKey, TEST_MESSAGES } from "./discord-channels";
import { HostedTournamentRepository } from "./hosted-tournament.repository";

export const SERVER_LINK_STATE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const TOKEN_URL = "https://discord.com/api/oauth2/token";
const ME_URL = "https://discord.com/api/users/@me";
const GUILD_INSTALL = "0";

export const BOT_SCOPES = "bot applications.commands identify";

export const BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.CreateInstantInvite,
  PermissionFlagsBits.ManageRoles,
].reduce((all, flag) => all | flag, 0n);

interface PendingServerLink {
  accountId: string;
  tournamentId: string;
}

interface LinkedServer {
  guildId: string;
  guildName: string;
  linkedBy: string;
}

@Injectable()
export class TournamentDiscordService {
  private readonly logger = new Logger(TournamentDiscordService.name);

  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly draftRepo: DraftRepository,
    private readonly appCache: AppCacheService,
    private readonly config: ConfigService,
    private readonly discord: DiscordService,
  ) {}

  async startServerLink(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ): Promise<{ url: string }> {
    const settings = this.settings();
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    const state = randomBytes(24).toString("base64url");
    const pending: PendingServerLink = {
      accountId: sub,
      tournamentId: tournament.id,
    };
    await this.appCache.set(
      CacheKeys.discordServerLinkState(state),
      pending,
      SERVER_LINK_STATE_TTL_MS,
    );

    const params = new URLSearchParams({
      client_id: settings.clientId,
      scope: BOT_SCOPES,
      permissions: BOT_PERMISSIONS.toString(),
      integration_type: GUILD_INSTALL,
      response_type: "code",
      redirect_uri: settings.redirectUri,
      state,
    });
    return { url: `${AUTHORIZE_URL}?${params.toString()}` };
  }

  async completeServerLink(
    sub: string,
    code: string,
    state: string,
  ): Promise<{ guildId: string; guildName: string }> {
    const settings = this.settings();
    const pending = await this.appCache.take<PendingServerLink>(
      CacheKeys.discordServerLinkState(state),
    );
    if (!pending || pending.accountId !== sub)
      throw new PDZError(ErrorCodes.USER.DISCORD_STATE_INVALID);

    const tournament = await this.tournamentRepo.findById(pending.tournamentId);
    assertCan(tournament, sub, "manageSettings");
    if (tournament.completed)
      throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED, {
        tournamentSlug: tournament.slug,
      });

    const server = await this.exchange(settings, code);
    const previousGuildId = await this.tournamentRepo.linkDiscordServer(
      tournament.id,
      server,
    );
    if (previousGuildId && previousGuildId !== server.guildId) {
      await this.tournamentRepo.clearDiscordTargets(tournament.id);
      await this.draftRepo.clearChannelsByTournament(tournament.id);
    }
    return { guildId: server.guildId, guildName: server.guildName };
  }

  async targets(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ): Promise<DiscordGuildTargets> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    const guildId = tournament.discordSettings?.guildId;
    if (!guildId)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Link a Discord server first.",
      });

    const targets = await this.discord.listTargets(guildId);
    if (!targets) throw new PDZError(ErrorCodes.TOURNAMENT.DISCORD_UNREACHABLE);
    return targets;
  }

  async sendTestMessage(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    channel: DiscordChannelKey = "signUpChannelId",
  ): Promise<{ delivered: boolean }> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    const { what, posts } = TEST_MESSAGES[channel];
    const channelId = tournament.discordSettings?.[channel];
    if (!channelId)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: `No ${what} channel is set for this tournament.`,
      });

    const delivered = await this.discord.sendMessage(channelId, {
      content: `This is a test message for **${tournament.name}**. If you can see this, ${posts} will post here.`,
    });
    return { delivered };
  }

  async unlink(leagueSlug: string, tournamentSlug: string, sub: string) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    await this.tournamentRepo.unlinkDiscord(tournament.id);
    await this.draftRepo.clearChannelsByTournament(tournament.id);
    return { message: "Discord server unlinked." };
  }

  private settings(): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } {
    const clientId = this.config.get<string>("DISCORD_CLIENT_ID");
    const clientSecret = this.config.get<string>("DISCORD_CLIENT_SECRET");
    const redirectUri = this.config.get<string>("DISCORD_OAUTH_REDIRECT_URI");
    if (!clientId || !clientSecret || !redirectUri)
      throw new PDZError(ErrorCodes.USER.DISCORD_NOT_CONFIGURED);
    return { clientId, clientSecret, redirectUri };
  }

  private async exchange(
    settings: { clientId: string; clientSecret: string; redirectUri: string },
    code: string,
  ): Promise<LinkedServer> {
    try {
      const tokenResponse = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: settings.clientId,
          client_secret: settings.clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: settings.redirectUri,
        }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!tokenResponse.ok) throw new Error(`token ${tokenResponse.status}`);
      const token = (await tokenResponse.json()) as {
        access_token?: string;
        guild?: { id?: unknown; name?: unknown };
      };
      if (!token.access_token) throw new Error("no access token");
      const guild = token.guild;
      if (typeof guild?.id !== "string") throw new Error("no server");

      const meResponse = await fetch(ME_URL, {
        headers: { Authorization: `Bearer ${token.access_token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!meResponse.ok) throw new Error(`me ${meResponse.status}`);
      const me = (await meResponse.json()) as { id?: unknown };
      if (typeof me.id !== "string") throw new Error("unexpected profile");

      return {
        guildId: guild.id,
        guildName: typeof guild.name === "string" ? guild.name : guild.id,
        linkedBy: me.id,
      };
    } catch (error) {
      this.logger.warn("Discord server link exchange failed", error);
      throw new PDZError(ErrorCodes.USER.DISCORD_EXCHANGE_FAILED);
    }
  }
}
