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
import { can } from "@modules/tournament/tournament-policy";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { TierList, TierListAccess, TierListOwner } from "./tier-list.domain";
import { TierListRead, TierListRepository } from "./tier-list.repository";

export type OwningLeague = LeagueMembers & {
  id: string;
  slug: string;
  name: string;
};

export type ResolvedTierList = {
  tierList: TierList;
  access: TierListAccess;
  tournament: HostedTournament | null;
  league: OwningLeague | null;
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
    if (tierList.tournamentId) return this.tournamentAccess(tierList, sub);

    const league = await this.owningLeague(tierList);
    return {
      tierList,
      access: tierList.ownerAccess(sub, league ? leagueRole(league, sub) : null),
      tournament: null,
      league,
    };
  }

  async canView(tierList: TierList, sub: string | undefined): Promise<boolean> {
    return (await this.accessTo(tierList, sub)).access !== "none";
  }

  async ownerFor(
    sub: string,
    leagueSlug: string | undefined,
  ): Promise<{ owner: TierListOwner; league: OwningLeague | null }> {
    if (!leagueSlug) return { owner: { kind: "user", sub }, league: null };
    const league = toOwningLeague(await this.leagueRepo.findBySlug(leagueSlug));
    if (!leagueRole(league, sub))
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    return { owner: { kind: "league", leagueId: league.id }, league };
  }

  async managedLeagues(
    sub: string | undefined,
  ): Promise<Map<string, OwningLeague & { role: LeagueRole }>> {
    if (!sub) return new Map();
    const docs = await this.leagueRepo.findManagedBy(sub);
    return new Map(
      docs.map((doc) => {
        const league = toOwningLeague(doc);
        return [league.id, { ...league, role: leagueRole(league, sub)! }];
      }),
    );
  }

  async visibleTournamentIds(
    tournamentIds: string[],
    sub: string | undefined,
  ): Promise<Set<string>> {
    const tournaments = await this.tournamentRepo.findManyByIds(tournamentIds);
    return this.audience.visibleIds(tournaments, sub);
  }

  async leaguesByIds(ids: string[]): Promise<OwningLeague[]> {
    return (await this.leagueRepo.findManyByIds([...new Set(ids)])).map(
      toOwningLeague,
    );
  }

  async leaguesById(ids: string[]): Promise<Map<string, OwningLeague>> {
    const docs = await this.leagueRepo.findManyByIds([...new Set(ids)]);
    return new Map(docs.map((doc) => [doc._id.toString(), toOwningLeague(doc)]));
  }

  async authorOf(
    resolved: Pick<ResolvedTierList, "tierList" | "league">,
  ): Promise<string | null> {
    if (resolved.league) return resolved.league.name;
    const { owner } = resolved.tierList;
    if (owner.kind !== "user") return null;
    return (await this.userService.displayNamesFor([owner.sub])).get(owner.sub) ?? null;
  }

  async bylineOf(tierList: TierList): Promise<string | null> {
    return this.authorOf({ tierList, league: await this.owningLeague(tierList) });
  }

  async displayNamesFor(subs: string[]): Promise<ReadonlyMap<string, string>> {
    return this.userService.displayNamesFor(subs);
  }

  private async tournamentAccess(
    tierList: TierList,
    sub: string | undefined,
  ): Promise<ResolvedTierList> {
    const tournament = await this.tournamentRepo
      .findById(tierList.tournamentId!)
      .catch(() => null);
    if (!tournament)
      return { tierList, access: "view", tournament: null, league: null };
    if (!(await this.audience.canView(tournament, sub)))
      return { tierList, access: "none", tournament: null, league: null };

    const organizer = can(tournament, sub, "manageSettings");
    const writable = organizer && !tierList.retiredAt && !tournament.completed;
    return {
      tierList,
      access: writable ? "edit" : "view",
      tournament,
      league: null,
    };
  }

  private async owningLeague(tierList: TierList): Promise<OwningLeague | null> {
    if (tierList.owner.kind !== "league") return null;
    const doc = await this.leagueRepo
      .findById(tierList.owner.leagueId)
      .catch(() => null);
    return doc ? toOwningLeague(doc) : null;
  }
}

function toOwningLeague(doc: LeagueDocument): OwningLeague {
  return {
    id: doc._id.toString(),
    slug: doc.slug,
    name: doc.name,
    owner: doc.owner,
    organizers: doc.organizers ?? [],
  };
}
