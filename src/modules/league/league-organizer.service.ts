import { hashInviteToken } from "@core/invite-token";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { generateSlug } from "@core/slug";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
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
  constructor(
    private readonly leagueRepo: LeagueRepository,
    private readonly inviteRepo: LeagueOrganizerInviteRepository,
    private readonly userService: UserService,
  ) {}

  async getOrganizers(leagueSlug: string, sub: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (!leagueRole(league, sub))
      throw new PDZError(ErrorCodes.LEAGUE.NOT_ORGANIZER, { leagueSlug });
    return this.organizersPayload(league, sub);
  }

  async createInvite(leagueSlug: string, sub: string) {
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

  async transferOwnership(
    leagueSlug: string,
    sub: string,
    organizerSub: string,
  ) {
    const league = await this.requireOwner(leagueSlug, sub);
    if (organizerSub === sub)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_IS_OWNER);
    if (leagueRole(league, organizerSub) !== "organizer")
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_NOT_FOUND, {
        organizerSub,
      });

    const moved = await this.leagueRepo.transferOwnership(
      league._id,
      sub,
      organizerSub,
    );
    if (!moved) throw new PDZError(ErrorCodes.LEAGUE.OWNERSHIP_CHANGED);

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

  async acceptInvite(leagueSlug: string, sub: string, token: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const tokenHash = hashInviteToken(token);
    const invite = await this.inviteRepo.findByTokenHash(tokenHash);
    if (!invite || !this.isUsable(invite, league))
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_INVALID);
    if (leagueRole(league, sub))
      throw new PDZError(ErrorCodes.LEAGUE.ALREADY_ORGANIZER);

    const claimed = await this.inviteRepo.claim(tokenHash, sub);
    if (!claimed)
      throw new PDZError(ErrorCodes.LEAGUE.ORGANIZER_INVITE_INVALID);

    const added = await this.leagueRepo
      .addOrganizer(league._id, { sub })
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
    const members = [
      league.owner,
      ...organizers.map((organizer) => organizer.sub),
    ];
    const [invites, profileIds, names] = await Promise.all([
      isOwner ? this.inviteRepo.findPendingByLeague(league._id) : [],
      this.userService.profileIdsFor(members),
      this.userService.displayNamesFor(members),
    ]);

    return {
      canEdit: isOwner,
      organizers: [
        {
          sub: league.owner,
          name: names.get(league.owner) ?? null,
          profileId: profileIds.get(league.owner),
          isOwner: true,
          isYou: isOwner,
        },
        ...organizers.map((organizer) => ({
          sub: organizer.sub,
          name: names.get(organizer.sub) ?? null,
          profileId: profileIds.get(organizer.sub),
          isOwner: false,
          isYou: organizer.sub === sub,
        })),
      ],
      invites: invites.map((invite) => ({
        id: invite._id.toString(),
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
