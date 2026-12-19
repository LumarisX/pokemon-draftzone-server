import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  LeagueMembers,
  LeagueRole,
  leagueRole,
} from "@modules/league/league-access";
import { LeagueRepository } from "@modules/league/league.repository";
import { LeagueDocument } from "@modules/league/league.schema";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { TierList, TierListAccess } from "./tier-list.domain";
import { TierListRead, TierListRepository } from "./tier-list.repository";

export type OrganizerLeague = LeagueMembers & {
  id: string;
  slug: string;
  name: string;
};

export type ResolvedTierList = {
  tierList: TierList;
  access: TierListAccess;
  tournament: HostedTournament | null;
  league: OrganizerLeague | null;
};

export type SharedWith = "public" | "tournaments";

export type TournamentLink = {
  name: string;
  leagueSlug: string;
  tournamentSlug: string;
};

const RANK: Record<TierListAccess, number> = {
  none: 0,
  view: 1,
  edit: 2,
  manage: 3,
};

@Injectable()
export class TierListAccessService {
  constructor(
    private readonly tierListRepo: TierListRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly leagueRepo: LeagueRepository,
    private readonly userService: UserService,
    private readonly audience: TournamentAudienceService,
  ) {}

  async resolve(
    idOrSlug: string,
    sub: string | undefined,
    needed: TierListAccess = "view",
    read?: TierListRead,
  ): Promise<ResolvedTierList> {
    const tierList = await this.tierListRepo.findById(idOrSlug, read);
    const resolved = await this.accessTo(tierList, sub);
    if (resolved.access === "none")
      throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
    if (RANK[resolved.access] < RANK[needed])
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    return resolved;
  }

  async accessTo(
    tierList: TierList,
    sub: string | undefined,
  ): Promise<ResolvedTierList> {
    const league = sub ? await this.organizerLeague(tierList) : null;
    return {
      tierList,
      access: tierList.accessFor(sub, !!league && !!leagueRole(league, sub)),
      tournament: null,
      league,
    };
  }

  async resolveForTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ): Promise<ResolvedTierList> {
    const tournament = await this.tournamentRepo.findBySlugCached(
      leagueSlug,
      tournamentSlug,
    );
    if (!tournament.hasTierList || !(await this.audience.canView(tournament, sub)))
      throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
    const tierList = await this.tierListRepo.findForTournament(tournament);
    return { ...(await this.accessTo(tierList, sub)), tournament };
  }

  async sharedBeyond(
    tierList: TierList,
    tournamentId: string,
  ): Promise<SharedWith | null> {
    if (tierList.visibility === "public") return "public";
    return (await this.tournamentRepo.isTierListUsed(tierList.id, {
      otherThan: tournamentId,
      live: true,
    }))
      ? "tournaments"
      : null;
  }

  async leagueRunBy(
    sub: string,
    leagueSlug: string | null | undefined,
  ): Promise<OrganizerLeague | null> {
    if (!leagueSlug) return null;
    const league = toOrganizerLeague(await this.leagueRepo.findBySlug(leagueSlug));
    if (!leagueRole(league, sub))
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    return league;
  }

  async managedLeagues(
    sub: string | undefined,
  ): Promise<Map<string, OrganizerLeague & { role: LeagueRole }>> {
    if (!sub) return new Map();
    const docs = await this.leagueRepo.findManagedBy(sub);
    return new Map(
      docs.map((doc) => {
        const league = toOrganizerLeague(doc);
        return [league.id, { ...league, role: leagueRole(league, sub)! }];
      }),
    );
  }

  async visibleTournamentsUsing(
    tierListIds: readonly string[],
    sub: string | undefined,
  ): Promise<Map<string, TournamentLink[]>> {
    const tournaments = await this.tournamentRepo.findUsingTierLists(tierListIds);
    const using = new Map<string, TournamentLink[]>(
      tierListIds.map((id) => [id, []]),
    );
    for (const tournament of await this.audience.visible(tournaments, sub))
      using.get(tournament.tierListId)?.push({
        name: tournament.name,
        leagueSlug: tournament.leagueSlug,
        tournamentSlug: tournament.slug,
      });
    return using;
  }

  async leaguesById(ids: string[]): Promise<Map<string, OrganizerLeague>> {
    const docs = await this.leagueRepo.findManyByIds([...new Set(ids)]);
    return new Map(docs.map((doc) => [doc._id.toString(), toOrganizerLeague(doc)]));
  }

  async authorOf({ owner }: TierList): Promise<string | null> {
    if (!owner) return null;
    return (await this.userService.displayNamesFor([owner])).get(owner) ?? null;
  }

  async displayNamesFor(subs: string[]): Promise<ReadonlyMap<string, string>> {
    return this.userService.displayNamesFor(subs);
  }

  private async organizerLeague(tierList: TierList): Promise<OrganizerLeague | null> {
    if (!tierList.editableBy) return null;
    const doc = await this.leagueRepo
      .findById(tierList.editableBy)
      .catch(() => null);
    return doc ? toOrganizerLeague(doc) : null;
  }
}

function toOrganizerLeague(doc: LeagueDocument): OrganizerLeague {
  return {
    id: doc._id.toString(),
    slug: doc.slug,
    name: doc.name,
    owner: doc.owner,
    organizers: doc.organizers ?? [],
  };
}
