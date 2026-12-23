import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ChannelType,
  Client,
  EmbedBuilder,
  Guild,
  GuildMember,
  Interaction,
  MessageFlags,
  PermissionFlagsBits,
  Role,
} from "discord.js";
import { DISCORD_CLIENT } from "./discord.constants";

export type DiscordMemberSummary = {
  id: string;
  roleIds: string[];
};

type SendMessagePayload = {
  content?: string;
  embeds?: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
};

export type DiscordButtonHandler = (
  action: string,
  targetId: string,
  interaction: ButtonInteraction,
) => Promise<void>;

export type DiscordTargets = {
  guildId?: string;
  roleId?: string;
  channelIds?: (string | undefined)[];
};

export type DiscordChannelOption = {
  id: string;
  name: string;
  category: string | null;
  canPost: boolean;
};

export type DiscordRoleBlock = "position" | "permissions";

export type DiscordRoleOption = {
  id: string;
  name: string;
  blocked: DiscordRoleBlock | null;
};

export type DiscordGuildTargets = {
  channels: DiscordChannelOption[];
  roles: DiscordRoleOption[];
};

const POSTABLE_CHANNEL_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
]);

const PRIVILEGED_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.MentionEveryone,
];

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const MEMBERS_PER_REQUEST = 100;
const MEMBER_LOOKUP_TIMEOUT_MS = 5_000;

@Injectable()
export class DiscordService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscordService.name);
  private ready = false;

  private readonly buttonHandlers = new Map<string, DiscordButtonHandler>();
  private interactionListenerAttached = false;

  constructor(
    @Inject(DISCORD_CLIENT) private readonly client: Client,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit() {
    const token = this.configService.get<string>("DISCORD_TOKEN");
    const disabled = this.configService.get<string>("DISCORD_DISABLED");

    if (!token || disabled === "true") {
      this.logger.warn(
        "Discord integration disabled (missing DISCORD_TOKEN or DISCORD_DISABLED=true).",
      );
      return;
    }

    try {
      await this.client.login(token);
      this.ready = true;
      this.logger.log("Discord client connected.");
    } catch (error) {
      this.logger.warn("Failed to connect Discord client.", error);
    }
  }

  async onModuleDestroy() {
    if (this.ready) {
      await this.client.destroy();
    }
  }

  isEnabled(): boolean {
    return this.ready && this.client.isReady();
  }

  async findMember(
    guildId: string,
    discordId?: string,
  ): Promise<DiscordMemberSummary | null> {
    if (!discordId || !SNOWFLAKE_PATTERN.test(discordId) || !this.isEnabled())
      return null;

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const member = await guild.members.fetch(discordId).catch(() => null);
      return member ? this.toSummary(member) : null;
    } catch (error) {
      this.logger.warn(`Failed to look up member in guild ${guildId}`, error);
      return null;
    }
  }

  async findMembers(
    guildId: string,
    discordIds: (string | undefined)[],
  ): Promise<Map<string, DiscordMemberSummary> | null> {
    const ids = [
      ...new Set(
        discordIds.filter(
          (id): id is string => !!id && SNOWFLAKE_PATTERN.test(id),
        ),
      ),
    ];
    if (!this.isEnabled()) return null;
    if (!ids.length) return new Map();

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const batches = Array.from(
        { length: Math.ceil(ids.length / MEMBERS_PER_REQUEST) },
        (_, index) =>
          ids.slice(
            index * MEMBERS_PER_REQUEST,
            (index + 1) * MEMBERS_PER_REQUEST,
          ),
      );
      const found = await Promise.all(
        batches.map((user) =>
          guild.members.fetch({ user, time: MEMBER_LOOKUP_TIMEOUT_MS }),
        ),
      );
      return new Map(
        found.flatMap((members) =>
          [...members.values()].map(
            (member) => [member.id, this.toSummary(member)] as const,
          ),
        ),
      );
    } catch (error) {
      this.logger.warn(`Failed to look up members in guild ${guildId}`, error);
      return null;
    }
  }

  mention(discordId?: string): string | null {
    if (!discordId || !SNOWFLAKE_PATTERN.test(discordId)) return null;
    return `<@${discordId}>`;
  }

  async fetchUser(userId: string): Promise<{ id: string; username: string } | null> {
    if (!SNOWFLAKE_PATTERN.test(userId) || !this.isEnabled()) return null;
    try {
      const user = await this.client.users.fetch(userId, { force: true });
      return { id: user.id, username: user.username };
    } catch (error) {
      this.logger.warn(`Failed to fetch Discord user ${userId}`, error);
      return null;
    }
  }

  async grantRole(
    guildId: string,
    memberId: string,
    roleId: string,
  ): Promise<boolean> {
    if (!this.isEnabled()) return false;
    try {
      const guild = await this.client.guilds.fetch(guildId);
      const role = await guild.roles.fetch(roleId);
      const refusal = role
        ? await this.roleRefusal(guild, role)
        : "the role does not exist";
      if (refusal) {
        this.logger.warn(
          `Refused to grant role ${roleId} in guild ${guildId}: ${refusal}`,
        );
        return false;
      }
      const member = await guild.members.fetch(memberId);
      if (!member.roles.cache.has(roleId)) {
        await member.roles.add(roleId);
      }
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to grant role ${roleId} to member ${memberId} in guild ${guildId}`,
        error,
      );
      return false;
    }
  }

  async findTargetProblems(targets: DiscordTargets): Promise<string[]> {
    const channelIds = (targets.channelIds ?? []).filter(
      (channelId): channelId is string => Boolean(channelId),
    );

    if (!targets.guildId)
      return targets.roleId || channelIds.length
        ? ["Set the Discord server before choosing a role or channel."]
        : [];

    if (!this.isEnabled()) return [];

    const guild = await this.client.guilds
      .fetch(targets.guildId)
      .catch(() => null);
    if (!guild) return ["The DraftZone bot is not in that Discord server."];

    const problems: string[] = [];

    if (targets.roleId) {
      const role = await guild.roles.fetch(targets.roleId).catch(() => null);
      const refusal = role
        ? await this.roleRefusal(guild, role)
        : "it is not a role in that Discord server";
      if (refusal) problems.push(`The coach role can't be used: ${refusal}.`);
    }

    for (const channelId of channelIds) {
      const channel = await this.client.channels
        .fetch(channelId)
        .catch(() => null);
      const channelGuildId =
        channel && "guildId" in channel ? channel.guildId : undefined;
      if (channelGuildId !== guild.id)
        problems.push(`Channel ${channelId} is not in that Discord server.`);
    }

    return problems;
  }

  async listTargets(guildId: string): Promise<DiscordGuildTargets | null> {
    if (!this.isEnabled()) return null;

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const bot = await guild.members.fetchMe();
      const [channels, roles] = await Promise.all([
        guild.channels.fetch(),
        guild.roles.fetch(),
      ]);

      const channelOptions = [...channels.values()]
        .filter(
          (channel): channel is NonNullable<typeof channel> =>
            !!channel && POSTABLE_CHANNEL_TYPES.has(channel.type),
        )
        .map((channel) => ({
          channel,
          permissions: channel.permissionsFor(bot),
        }))
        .filter(({ permissions }) =>
          permissions.has(PermissionFlagsBits.ViewChannel),
        )
        .sort(
          (a, b) =>
            (a.channel.parent?.rawPosition ?? -1) -
              (b.channel.parent?.rawPosition ?? -1) ||
            a.channel.rawPosition - b.channel.rawPosition,
        )
        .map(({ channel, permissions }) => ({
          id: channel.id,
          name: channel.name,
          category: channel.parent?.name ?? null,
          canPost: permissions.has(PermissionFlagsBits.SendMessages),
        }));

      const roleOptions = [...roles.values()]
        .filter((role) => role.id !== guild.id && !role.managed)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({
          id: role.id,
          name: role.name,
          blocked: this.roleBlock(role, bot),
        }));

      return { channels: channelOptions, roles: roleOptions };
    } catch (error) {
      this.logger.warn(`Failed to list targets in guild ${guildId}`, error);
      return null;
    }
  }

  private roleBlock(role: Role, bot: GuildMember | null): DiscordRoleBlock | null {
    if (PRIVILEGED_PERMISSIONS.some((flag) => role.permissions.has(flag)))
      return "permissions";
    if (!bot || role.position >= bot.roles.highest.position) return "position";
    return null;
  }

  private async roleRefusal(guild: Guild, role: Role): Promise<string | null> {
    if (role.id === guild.id) return "it is the @everyone role";
    if (role.managed) return "it is managed by an integration";

    const bot = await guild.members.fetchMe().catch(() => null);
    switch (this.roleBlock(role, bot)) {
      case "permissions":
        return "it carries moderator or admin permissions";
      case "position":
        return "the DraftZone bot's role must sit above it";
      default:
        return null;
    }
  }

  registerButtonHandler(scope: string, handler: DiscordButtonHandler): void {
    this.buttonHandlers.set(scope, handler);
    this.attachInteractionListener();
  }

  private attachInteractionListener(): void {
    if (this.interactionListenerAttached) return;
    this.interactionListenerAttached = true;
    this.client.on("interactionCreate", (interaction) => {
      void this.dispatchButtonInteraction(interaction);
    });
  }

  private async dispatchButtonInteraction(
    interaction: Interaction,
  ): Promise<void> {
    if (!interaction.isButton()) return;
    const [scope, action, targetId] = interaction.customId.split(":");
    const handler = this.buttonHandlers.get(scope);
    if (!handler || !action || !targetId) return;
    try {
      await handler(action, targetId, interaction);
    } catch (error) {
      this.logger.warn(
        `Failed to handle button interaction ${interaction.customId}`,
        error,
      );
      if (!interaction.replied && !interaction.deferred) {
        await interaction
          .reply({
            content: "Failed to process this action.",
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => {});
      }
    }
  }

  async sendMessage(
    channelId: string,
    payload: SendMessagePayload,
  ): Promise<boolean> {
    if (!this.isEnabled()) return false;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel?.isTextBased() || !channel.isSendable()) return false;
      await channel.send(payload);
      return true;
    } catch (error) {
      this.logger.warn(`Failed to send message to channel ${channelId}`, error);
      return false;
    }
  }

  private toSummary(member: GuildMember): DiscordMemberSummary {
    return { id: member.id, roleIds: [...member.roles.cache.keys()] };
  }
}
