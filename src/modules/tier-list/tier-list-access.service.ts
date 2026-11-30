import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  LeagueMembers,
  LeagueRole,
  leagueRole,
  organizerName,
} from "@modules/league/league-access";
import { LeagueRepository } from "@modules/league/league.repository";
import { LeagueDocument } from "@modules/league/league.schema";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { can } from "@modules/tournament/tournament-policy";
import { Injectable } from "@nestjs/common";
import { TierList, TierListAccess, TierListOwner } from "./tier-list.domain";
import { TierListRepository } from "./tier-list.repository";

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
  ) {}

  async resolve(
    idOrSlug: string,
    sub: string | undefined,
    needed: TierListAccess = "view",
  ): Promise<ResolvedTierList> {
    const tierList = await this.tierListRepo.findById(idOrSlug);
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

  async listedLeagues(): Promise<OwningLeague[]> {
    return (await this.leagueRepo.findListed()).map(toOwningLeague);
  }

  async leaguesById(ids: string[]): Promise<Map<string, OwningLeague>> {
    const docs = await this.leagueRepo.findManyByIds([...new Set(ids)]);
    return new Map(docs.map((doc) => [doc._id.toString(), toOwningLeague(doc)]));
  }

  authorOf(resolved: Pick<ResolvedTierList, "tierList" | "league">): string | null {
    return resolved.league?.name ?? resolved.tierList.authorName ?? null;
  }

  actorName(
    resolved: Pick<ResolvedTierList, "tierList" | "league"> &
      Partial<Pick<ResolvedTierList, "tournament">>,
    sub: string,
  ): string | undefined {
    if (resolved.tournament)
      return resolved.tournament.staffName(sub) ?? undefined;
    if (resolved.league) return organizerName(resolved.league, sub) ?? undefined;
    return resolved.tierList.isOwnedBy(sub) ? resolved.tierList.authorName : undefined;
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
    ownerName: doc.ownerName,
    organizers: doc.organizers ?? [],
  };
}

export function atLeast(access: TierListAccess, needed: TierListAccess): boolean {
  return RANK[access] >= RANK[needed];
}
