import { hashInviteToken } from "@core/invite-token";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { generateSlug } from "@core/slug";
import { DisplayNameChangedEvent, USER_EVENTS } from "@modules/user/user.events";
import { UserService } from "@modules/user/user.service";
import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { leagueRole } from "./league-access";
import { LeagueOrganizerInviteRepository } from "./league-organizer-invite.repository";
import { LeagueOrganizerInviteDocument } from "./league-organizer-invite.schema";
import { LeagueRepository } from "./league.repository";
import { LeagueDocument } from "./league.schema";

export const LEAGUE_ORGANIZER_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_LEAGUE_ORGANIZER_INVITES = 10;
const LEAGUE_ORGANIZER_INVITE_TOKEN_LENGTH = 32;

@Injectable()
export class LeagueOrganizerService {
  private readonly logger = new Logger(LeagueOrganizerService.name);

  constructor(
    private readonly leagueRepo: LeagueRepository,
    private readonly inviteRepo: LeagueOrganizerInviteRepository,
    private readonly userService: UserService,
  ) {}

  @OnEvent(USER_EVENTS.displayNameChanged, { async: true })
  async followDisplayName({
    accountId,
    previous,
    next,
  }: DisplayNameChangedEvent): Promise<void> {
    try {
      await this.leagueRepo.renameOrganizerEverywhere(accountId, previous, next);
    } catch (error) {
      this.logger.warn(
        `Failed to carry a display name change to ${accountId}'s organizer seats`,
        error,
      );
    }
  }

  async getOrganizers(leagueSlug: string, sub: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (!leagueRole(league, sub))
      throw new PDZError(ErrorCodes.LEAGUE.NOT_ORGANIZER, { leagueSlug });
    return this.organizersPayload(league, sub);
  }

  async createInvite(leagueSlug: string, sub: string, name: string) {
    const league = await this.requireOwner(leagueSlug, sub);

    const pending = await this.inviteRepo.countPendingByLeague(league._id);
    if (pending >= MAX_PENDING_LEAGUE_ORGANIZER_INVITES)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_LIMIT, {
        limit: MAX_PENDING_LEAGUE_ORGANIZER_INVITES,
      });

    const token = generateSlug(LEAGUE_ORGANIZER_INVITE_TOKEN_LENGTH);
    const invite = await this.inviteRepo.create({
      leagueId: league._id,
      tokenHash: hashInviteToken(token),
      name,
      createdBy: sub,
      expiresAt: new Date(Date.now() + LEAGUE_ORGANIZER_INVITE_TTL_MS),
    });

    return {
      ...(await this.organizersPayload(league, sub)),
      created: { id: invite._id.toString(), token },
    };
  }

  async revokeInvite(leagueSlug: string, sub: string, inviteId: string) {
    const league = await this.requireOwner(leagueSlug, sub);
    await this.inviteRepo.deletePending(league._id, inviteId);
    return this.organizersPayload(league, sub);
  }

  async removeOrganizer(
    leagueSlug: string,
    sub: string,
    organizerSub: string,
  ) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const isOwner = league.owner === sub;
    if (!isOwner && organizerSub !== sub)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_OWNER, { leagueSlug });
    if (organizerSub === league.owner)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_IS_OWNER);
    if (leagueRole(league, organizerSub) !== "organizer")
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_NOT_FOUND, {
        organizerSub,
      });

    await this.leagueRepo.removeOrganizer(league._id, organizerSub);
    if (!isOwner) return { left: true };
    return this.organizersPayload(
      await this.leagueRepo.findBySlug(leagueSlug),
      sub,
    );
  }

  async renameOrganizer(
    leagueSlug: string,
    sub: string,
    organizerSub: string,
    nickname?: string,
  ) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (league.owner !== sub && organizerSub !== sub)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_OWNER, { leagueSlug });
    const role = leagueRole(league, organizerSub);
    if (!role)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_NOT_FOUND, {
        organizerSub,
      });

    const name =
      nickname || (await this.userService.displayNameOf(organizerSub));
    if (name && role === "owner")
      await this.leagueRepo.setOwnerName(league._id, name);
    else if (name)
      await this.leagueRepo.setOrganizerName(league._id, organizerSub, name);
    return this.organizersPayload(
      await this.leagueRepo.findBySlug(leagueSlug),
      sub,
    );
  }

  async previewInvite(leagueSlug: string, sub: string, token: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const invite = await this.inviteRepo.findByTokenHash(
      hashInviteToken(token),
    );
    if (!invite || !this.isUsable(invite, league))
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_INVALID);

    return {
      leagueName: league.name,
      expiresAt: invite.expiresAt,
      alreadyOrganizer: leagueRole(league, sub) !== null,
    };
  }

  async acceptInvite(
    leagueSlug: string,
    sub: string,
    token: string,
    nickname?: string,
  ) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const tokenHash = hashInviteToken(token);
    const invite = await this.inviteRepo.findByTokenHash(tokenHash);
    if (!invite || !this.isUsable(invite, league))
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_INVALID);
    if (leagueRole(league, sub))
      throw new PDZError(ErrorCodes.LEAGUE.ALREADY_ORGANIZER);

    const name =
      nickname || (await this.userService.displayNameOf(sub)) || invite.name;

    const claimed = await this.inviteRepo.claim(tokenHash, sub);
    if (!claimed)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_INVALID);

    const added = await this.leagueRepo
      .addOrganizer(league._id, { sub, name })
      .catch(async (error: unknown) => {
        await this.inviteRepo.release(claimed._id);
        throw error;
      });
    if (!added) {
      await this.inviteRepo.release(claimed._id);
      throw new PDZError(ErrorCodes.LEAGUE.ALREADY_ORGANIZER);
    }

    return { leagueSlug: league.slug };
  }

  private isUsable(
    invite: LeagueOrganizerInviteDocument,
    league: LeagueDocument,
  ): boolean {
    return (
      invite.leagueId.toString() === league._id.toString() &&
      !invite.acceptedAt &&
      invite.expiresAt.getTime() > Date.now()
    );
  }

  private async organizersPayload(league: LeagueDocument, sub: string) {
    const isOwner = league.owner === sub;
    const organizers = league.organizers ?? [];
    const [invites, profileIds, ownerName] = await Promise.all([
      isOwner ? this.inviteRepo.findPendingByLeague(league._id) : [],
      this.userService.profileIdsFor([
        league.owner,
        ...organizers.map((organizer) => organizer.sub),
      ]),
      league.ownerName
        ? league.ownerName
        : this.userService.displayNameOf(league.owner),
    ]);

    return {
      canEdit: isOwner,
      organizers: [
        {
          sub: league.owner,
          name: ownerName ?? null,
          profileId: profileIds.get(league.owner),
          isOwner: true,
          isYou: isOwner,
        },
        ...organizers.map((organizer) => ({
          sub: organizer.sub,
          name: organizer.name,
          profileId: profileIds.get(organizer.sub),
          isOwner: false,
          isYou: organizer.sub === sub,
        })),
      ],
      invites: invites.map((invite) => ({
        id: invite._id.toString(),
        name: invite.name,
        createdAt: invite.createdAt ?? null,
        expiresAt: invite.expiresAt,
      })),
    };
  }

  private async requireOwner(leagueSlug: string, sub: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (league.owner !== sub)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_OWNER, { leagueSlug });
    return league;
  }
}
