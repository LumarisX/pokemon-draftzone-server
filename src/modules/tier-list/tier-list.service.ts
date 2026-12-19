import { VersionedCache } from "@core/cache/versioned-cache";
import { TransactionRunner } from "@core/database/transaction-runner";
import { getFormat } from "@core/data/formats/formats";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  getScores,
  rulesetScorePool,
  ScorePool,
  scoreEntry,
  StatScores,
} from "@modules/data/domain/specie-stats";
import { isListed } from "@modules/league/league-directory";
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogType } from "@modules/tournament-log/tournament-log.schema";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import {
  HostedTournamentDocument,
  HostedTournamentEntity,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ID, toID } from "@pkmn/data";
import { Model, Types } from "mongoose";
import { DraftRulesLockService, UnlockInput } from "./draft-rules-lock.service";
import { RevisionKind } from "./tier-list-revision.schema";
import {
  OwningLeague,
  ResolvedTierList,
  TierListAccessService,
} from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import {
  BrowseTierListsDto,
  CompareTierListDto,
  CreateTierListDto,
  ForkTierListDto,
  UpdateTierListDto,
  UpdateTierListSettingsDto,
} from "./tier-list.dto";
import {
  ClientTierInput,
  ClientTierPokemonInput,
  TierList,
  TierListPokemon,
  tierListScorePool,
} from "./tier-list.domain";
import { defaultFormes, isTierRow } from "./tier-list.formes";
import { TierListMapper } from "./tier-list.mapper";
import {
  CACHED_TIER_LISTS,
  normalizeTag,
  TierListRepository,
  TierListSummary,
} from "./tier-list.repository";
import {
  applyState,
  diffStates,
  emptyState,
  TierListState,
  toState,
} from "./tier-list.state";

type TierPokemonView = {
  id: string;
  name: string;
  types: readonly string[];
  abilities: string[];
  bst: number;
  scores: StatScores;
  stats: unknown;
  notes?: string;
  addons?: unknown[];
  draftBanned?: boolean;
  banned?: {
    moves?: string[];
    abilities?: string[];
  };
  bannedAbilities?: string[];
  formes?: { id: string; name: string }[];
};

type TierView = {
  id: string;
  name: string;
  cost: number;
  pokemon: TierPokemonView[];
};

type TierListView = {
  tiers: TierView[];
  banned: TierPokemonView[];
  untiered?: TierPokemonView[];
};

export function normalizeTags(tags: string[] | undefined): string[] | undefined {
  if (!tags) return undefined;
  return [...new Set(tags.map(normalizeTag).filter(Boolean))];
}

export function stateFromClient(
  tiers: ClientTierInput[],
  banned: ClientTierPokemonInput[],
  format: string,
  ruleset: string,
  listBans: { moves?: string[]; abilities?: string[] } = {},
): TierListState {
  const draft = new TierList({
    id: new Types.ObjectId().toString(),
    slug: "",
    name: "",
    createdBy: "",
    owner: { kind: "user", sub: "" },
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format,
    ruleset,
  });
  draft.applyTierUpdate(tiers, banned, listBans);
  return toState(draft);
}

type PublicTournament = {
  name: string;
  tournamentSlug: string;
  leagueSlug: string | null;
};

function withTournament(
  row: TierListSummary,
  tournaments: Map<string, PublicTournament>,
): TierListSummary {
  if (!row.tournament) return row;
  const tournament = tournaments.get(row.tournament.id);
  return {
    ...row,
    authorName: tournament?.name ?? row.authorName,
    tournament: {
      id: row.tournament.id,
      name: tournament?.name ?? null,
      tournamentSlug: tournament?.tournamentSlug ?? null,
      leagueSlug: tournament?.leagueSlug ?? null,
    },
  };
}

export function cloneTierList(tierList: TierList): TierList {
  const clone = new TierList({
    id: tierList.id,
    slug: tierList.slug,
    name: tierList.name,
    createdBy: tierList.createdBy,
    owner: tierList.owner,
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format: tierList.format.name,
    ruleset: tierList.ruleset.name,
  });
  applyState(clone, toState(tierList));
  return clone;
}

@Injectable()
export class TierListService {
  private readonly views = new VersionedCache<TierListView>(
    CACHED_TIER_LISTS * 2,
  );

  constructor(
    private readonly tierListRepo: TierListRepository,
    private readonly access: TierListAccessService,
    private readonly history: TierListHistoryService,
    private readonly revisionRepo: TierListRevisionRepository,
    private readonly teamRepo: TeamRepository,
    private readonly logWriter: TournamentLogWriter,
    private readonly transactions: TransactionRunner,
    @InjectModel(HostedTournamentEntity.name)
    private readonly tournamentModel: Model<HostedTournamentDocument>,
    private readonly lock: DraftRulesLockService,
  ) {}

  async getTierList(
    tierListSlug: string,
    sub: string | undefined,
    edit: boolean,
  ) {
    const resolved = await this.access.resolve(
      tierListSlug,
      sub,
      edit ? "edit" : "view",
    );
    const { tierList } = resolved;
    const view = await this.tierView(tierList, edit);

    return {
      tierList: view.tiers,
      banned: view.banned,
      bannedMoves: tierList.banned.moves,
      bannedAbilities: tierList.banned.abilities,
      ...(view.untiered && { untiered: view.untiered }),
      format: tierList.format.name,
      ruleset: tierList.ruleset.name,
      name: tierList.name,
      description: tierList.description,
      meta: await this.meta(resolved, sub),
    };
  }

  private async meta(resolved: ResolvedTierList, sub: string | undefined) {
    const { tierList, tournament, access, league } = resolved;
    const source = tierList.copiedFrom
      ? await this.tierListRepo.findById(tierList.copiedFrom).catch(() => null)
      : null;
    const sourceResolved =
      source && !source.isTournamentCopy
        ? await this.access.accessTo(source, sub)
        : null;
    const sourceVisible = !!sourceResolved && sourceResolved.access !== "none";

    return {
      slug: tierList.slug,
      authorName: await this.access.authorOf(resolved),
      owner: league
        ? { kind: "league" as const, slug: league.slug, name: league.name }
        : { kind: "user" as const },
      visibility: tierList.visibility,
      tags: tierList.tags,
      featured: tierList.featured,
      official: tierList.official,
      version: tierList.version,
      forkCount: tierList.forkCount,
      useCount: tierList.useCount,
      updatedAt: tierList.updatedAt ?? null,
      access,
      retired: !!tierList.retiredAt,
      locked:
        !!tournament &&
        tournament.tierListId === tierList.id &&
        !tournament.completed &&
        (await this.lock.isLocked(tournament)),
      copiedFrom: !tierList.copiedFrom
        ? null
        : sourceVisible && source && sourceResolved
          ? {
              slug: source.slug,
              name: source.name,
              authorName: await this.access.authorOf(sourceResolved),
              behind:
                tierList.copiedFromVersion !== undefined &&
                source.version > tierList.copiedFromVersion,
            }
          : { slug: null, name: null, authorName: null, behind: false },
      tournament: tournament
        ? {
            name: tournament.name,
            leagueSlug: tournament.leagueSlug,
            tournamentSlug: tournament.slug,
            current: tournament.tierListId === tierList.id,
          }
        : null,
    };
  }

  async getSettings(tierListSlug: string, sub: string | undefined) {
    const { tierList, access } = await this.access.resolve(tierListSlug, sub, "view");
    return { ...TierListMapper.toSettingsPayload(tierList), access };
  }

  async updateSettings(
    tierListSlug: string,
    sub: string,
    dto: UpdateTierListSettingsDto,
  ) {
    const resolved = await this.access.resolve(tierListSlug, sub, "edit");
    const { tierList } = resolved;
    const managesPreset = !tierList.isTournamentCopy && resolved.access === "manage";

    const presetOnly = dto.visibility !== undefined || dto.tags !== undefined;
    if (presetOnly && tierList.isTournamentCopy)
      throw new PDZError(ErrorCodes.TIER_LIST.TOURNAMENT_COPY);
    const ownerOnly =
      presetOnly || dto.format !== undefined || dto.ruleset !== undefined;
    if (ownerOnly && !tierList.isTournamentCopy && !managesPreset)
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    if (dto.format !== undefined) getFormat(dto.format);
    if (dto.ruleset !== undefined) getRuleset(dto.ruleset);

    const rulesChanged =
      (dto.format !== undefined && dto.format !== tierList.format.name) ||
      (dto.ruleset !== undefined && dto.ruleset !== tierList.ruleset.name);
    const tournament =
      resolved.tournament?.tierListId === tierList.id ? resolved.tournament : null;
    const unlockedLock =
      rulesChanged && tournament ? await this.lock.check(tournament, dto) : false;

    const updated = await this.transactions.run(async () => {
      const result = await this.tierListRepo.updateSettings(tierList.id, {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.description !== undefined && {
          description: dto.description.trim() || null,
        }),
        ...(dto.tags !== undefined && { tags: normalizeTags(dto.tags) }),
        ...(dto.visibility !== undefined && { visibility: dto.visibility }),
        ...(dto.format !== undefined && { format: dto.format }),
        ...(dto.ruleset !== undefined && { ruleset: dto.ruleset }),
      });

      if (tournament && unlockedLock)
        await this.lock.recordUnlock(tournament, sub, dto.reason);
      if (rulesChanged && tournament)
        await this.logWriter.record(tournament, sub, {
          type: "tier-list.edited",
          summary: `Changed the tier list's format or ruleset to ${result.format.name} · ${result.ruleset.name}`,
          target: { kind: "tier-list", id: tierList.slug, name: tierList.name },
          before: { format: tierList.format.name, ruleset: tierList.ruleset.name },
          after: { format: result.format.name, ruleset: result.ruleset.name },
          reason: dto.reason,
        });
      return result;
    });

    return {
      message: "Tier list settings saved.",
      settings: TierListMapper.toSettingsPayload(updated),
    };
  }

  async browse(dto: BrowseTierListsDto, sub: string | undefined) {
    const scope = dto.scope ?? "public";
    if ((scope === "mine" || scope === "leagues") && !sub) {
      throw new PDZError(ErrorCodes.AUTH.UNAUTHORIZED);
    }

    const limit = dto.limit ?? 24;
    const skip = dto.skip ?? 0;
    const managed = await this.access.managedLeagues(sub);
    const tournaments =
      scope === "public"
        ? await this.publicTournaments(sub)
        : new Map<string, PublicTournament>();
    const { rows, total } = await this.tierListRepo.browse({
      sub,
      leagueRoles: new Map(
        [...managed].map(([id, league]) => [id, league.role]),
      ),
      publicTournamentIds: [...tournaments.keys()],
      scope,
      query: dto.q,
      format: dto.format,
      ruleset: dto.ruleset,
      tag: dto.tag,
      pokemon: dto.pokemon,
      official: dto.official === "true",
      officialFirst: dto.officialFirst === "true",
      sort: dto.sort ?? "updated",
      limit,
      skip,
    });

    const owned = await this.withOwners(rows, managed);
    return {
      tierLists: owned.map((row) => withTournament(row, tournaments)),
      total,
      limit,
      skip,
    };
  }

  private async publicTournaments(
    sub: string | undefined,
  ): Promise<Map<string, PublicTournament>> {
    const docs = await this.tournamentModel
      .find({ advertised: true, visibility: { $ne: "private" } })
      .select("name slug league signUpAccess phase")
      .lean()
      .exec();
    if (!docs.length) return new Map();
    const leagues = await this.access.leaguesByIds(
      docs.map((doc) => doc.league.toString()),
    );
    const leagueSlugs = new Map(leagues.map((league) => [league.id, league.slug]));
    const approved = await this.teamRepo.countApprovedByTournaments(
      docs.map((doc) => doc._id),
    );
    const live = docs.filter((doc) =>
      isListed(
        doc.phase,
        doc.signUpAccess,
        approved.get(doc._id.toString()) ?? 0,
      ),
    );
    const seen = await this.access.visibleTournamentIds(
      live.map((doc) => doc._id.toString()),
      sub,
    );
    return new Map(
      live
        .filter((doc) => seen.has(doc._id.toString()))
        .map((doc) => [
          doc._id.toString(),
          {
            name: doc.name,
            tournamentSlug: doc.slug,
            leagueSlug: leagueSlugs.get(doc.league.toString()) ?? null,
          },
        ]),
    );
  }

  private async withOwners(
    rows: TierListSummary[],
    known: Map<string, OwningLeague>,
  ): Promise<TierListSummary[]> {
    const missing = rows.flatMap((row) =>
      row.owner.kind === "league" && !known.has(row.owner.id) ? [row.owner.id] : [],
    );
    const fetched = missing.length
      ? await this.access.leaguesById(missing)
      : new Map<string, OwningLeague>();
    const people = await this.access.displayNamesFor(
      rows.flatMap((row) =>
        row.owner.kind === "user" && row.owner.sub ? [row.owner.sub] : [],
      ),
    );
    return rows.map((row) => {
      if (row.owner.kind === "user")
        return {
          ...row,
          authorName: row.owner.sub ? people.get(row.owner.sub) : undefined,
          owner: { kind: "user" },
        };
      const league = known.get(row.owner.id) ?? fetched.get(row.owner.id);
      return {
        ...row,
        authorName: league?.name,
        owner: {
          kind: "league",
          id: row.owner.id,
          slug: league?.slug ?? null,
          name: league?.name ?? null,
        },
      };
    });
  }

  async create(dto: CreateTierListDto, sub: string) {
    getFormat(dto.format);
    getRuleset(dto.ruleset);

    const state = dto.tiers
      ? stateFromClient(
          dto.tiers as ClientTierInput[],
          (dto.banned ?? []) as ClientTierPokemonInput[],
          dto.format,
          dto.ruleset,
          { moves: dto.bannedMoves, abilities: dto.bannedAbilities },
        )
      : emptyState();
    const { owner, league } = await this.access.ownerFor(sub, dto.league);

    const created = await this.transactions.run(async () => {
      const tierList = await this.tierListRepo.create({
        name: dto.name.trim(),
        description: dto.description?.trim() || undefined,
        createdBy: sub,
        owner,
        format: dto.format,
        ruleset: dto.ruleset,
        tags: normalizeTags(dto.tags),
        state,
      });
      await this.history.recordCreated({
        tierList,
        actor: sub,
        kind: dto.tiers ? "import" : "create",
        summary: dto.tiers ? "Imported from a sheet" : "Created",
      });
      return tierList;
    });

    return {
      id: created.id,
      slug: created.slug,
      name: created.name,
      league: league?.slug ?? null,
    };
  }

  async fork(tierListSlug: string, dto: ForkTierListDto, sub: string) {
    const { tierList: source } = await this.access.resolve(tierListSlug, sub, "view");
    const { owner, league } = await this.access.ownerFor(sub, dto.league);

    const created = await this.transactions.run(async () => {
      const tierList = await this.tierListRepo.create({
        name: dto.name?.trim() || `${source.name} (copy)`,
        description: source.description,
        createdBy: sub,
        owner,
        format: source.format.name,
        ruleset: source.ruleset.name,
        tags: source.isTournamentCopy ? [] : source.tags,
        copiedFrom: new Types.ObjectId(source.id),
        copiedFromVersion: source.version,
        state: toState(source),
      });
      await this.history.recordCreated({
        tierList,
        actor: sub,
        kind: "fork",
        summary: `Forked from ${source.name}`,
      });
      await this.tierListRepo.incrementForkCount(source.id);
      return tierList;
    });

    return {
      id: created.id,
      slug: created.slug,
      name: created.name,
      copiedFrom: source.slug,
      league: league?.slug ?? null,
    };
  }

  async moveToLeague(tierListSlug: string, sub: string, leagueSlug: string) {
    const { tierList } = await this.access.resolve(tierListSlug, sub, "view");
    if (tierList.isTournamentCopy)
      throw new PDZError(ErrorCodes.TIER_LIST.TOURNAMENT_COPY);
    if (!tierList.isOwnedBy(sub))
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    const { owner, league } = await this.access.ownerFor(sub, leagueSlug);
    if (owner.kind !== "league" || !league)
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    const moved = await this.tierListRepo.moveToLeague(
      tierList.id,
      sub,
      owner.leagueId,
    );
    if (!moved) throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    return { slug: tierList.slug, league: league.slug };
  }

  async remove(tierListSlug: string, sub: string) {
    const { tierList, access } = await this.access.resolve(tierListSlug, sub, "view");
    if (tierList.isTournamentCopy)
      throw new PDZError(ErrorCodes.TIER_LIST.TOURNAMENT_COPY);
    if (access !== "manage")
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    const dependents = await this.tournamentModel
      .find({ tierList: new Types.ObjectId(tierList.id) })
      .select("name")
      .lean()
      .exec();

    if (dependents.length) {
      throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
        reason: `In use by ${dependents.length} tournament(s): ${dependents
          .map((tournament) => tournament.name)
          .join(", ")}`,
      });
    }

    await this.transactions.run(async () => {
      await this.tierListRepo.deleteById(tierList.id);
      await this.revisionRepo.deleteForTierList(tierList.id);
    });
    return { message: "Tier list deleted." };
  }

  async updateTierList(
    tierListSlug: string,
    sub: string,
    dto: UpdateTierListDto,
  ) {
    const resolved = await this.access.resolve(tierListSlug, sub, "edit", {
      fresh: true,
    });
    const { tierList } = resolved;

    const working = cloneTierList(tierList);
    working.applyTierUpdate(
      dto.tiers as ClientTierInput[],
      (dto.banned ?? []) as ClientTierPokemonInput[],
      { moves: dto.bannedMoves, abilities: dto.bannedAbilities },
    );

    const saved = await this.save(resolved, sub, {
      next: toState(working),
      expectedVersion: dto.version ?? tierList.version,
      kind: dto.kind ?? "edit",
      reason: dto.reason,
      unlocked: dto.unlocked,
    });

    return {
      message: "Tier list updated successfully",
      version: saved.version,
      summary: saved.summary,
      ...(saved.merged && { merged: true }),
      orphanedRequirements: this.orphanedRequirements(resolved),
    };
  }

  async save(
    resolved: ResolvedTierList,
    sub: string,
    input: UnlockInput & {
      next: TierListState;
      expectedVersion: number;
      kind: RevisionKind;
      restoredFrom?: number;
      logType?: TournamentLogType;
      summaryPrefix?: string;
    },
  ) {
    const { tierList, tournament } = resolved;
    const current = !!tournament && tournament.tierListId === tierList.id;
    const unlockedLock =
      tournament && current ? await this.lock.check(tournament, input) : false;

    return this.transactions.run(async () => {
      const saved = await this.history.saveState({
        tierList,
        next: input.next,
        expectedVersion: input.expectedVersion,
        actor: sub,
        kind: input.kind,
        restoredFrom: input.restoredFrom,
        summaryPrefix: input.summaryPrefix,
      });
      if (tournament && unlockedLock && saved.changes.length)
        await this.lock.recordUnlock(tournament, sub, input.reason);
      if (tournament && current && saved.changes.length)
        await this.logWriter.record(tournament, sub, {
          type:
            input.logType ??
            (input.kind === "revert" ? "tier-list.reverted" : "tier-list.edited"),
          summary: saved.summary,
          target: { kind: "tier-list", id: tierList.slug, name: tierList.name },
          details: { version: saved.version, changes: saved.changes },
          reason: input.reason,
        });
      return saved;
    });
  }

  private orphanedRequirements(resolved: ResolvedTierList) {
    const { tierList, tournament } = resolved;
    if (!tournament || tournament.tierListId !== tierList.id) return [];
    const tierIds = new Set(tierList.tiers.map((tier) => tier.id));
    const orphans = tournament.tierRequirements.filter(
      (requirement) => !tierIds.has(requirement.tierId),
    );
    return orphans.length
      ? [{ tournament: tournament.name, requirements: orphans.length }]
      : [];
  }

  async revisions(tierListSlug: string, sub: string | undefined, before?: number) {
    const resolved = await this.access.resolve(tierListSlug, sub, "view");
    return {
      current: resolved.tierList.version,
      ...(await this.history.list(
        resolved.tierList.id,
        (actors) => this.access.displayNamesFor(actors),
        before,
      )),
    };
  }

  async revision(tierListSlug: string, sub: string | undefined, version: number) {
    const resolved = await this.access.resolve(tierListSlug, sub, "view");
    const revision = await this.history.revision(resolved.tierList.id, version);
    const names = await this.access.displayNamesFor([revision.actor]);
    return {
      version: revision.version,
      at: revision.createdAt,
      actorName: names.get(revision.actor) ?? null,
      kind: revision.kind,
      summary: revision.summary,
      changes: revision.changes ?? [],
      restoredFrom: revision.restoredFrom,
    };
  }

  async revert(
    tierListSlug: string,
    sub: string,
    version: number,
    input: UnlockInput & { version: number },
  ) {
    const resolved = await this.access.resolve(tierListSlug, sub, "edit", {
      fresh: true,
    });
    const revision = await this.history.revision(resolved.tierList.id, version);
    const saved = await this.save(resolved, sub, {
      next: revision.state,
      expectedVersion: input.version,
      kind: "revert",
      restoredFrom: version,
      reason: input.reason,
      unlocked: input.unlocked,
    });
    return {
      message: `Restored version ${version}.`,
      version: saved.version,
      orphanedRequirements: this.orphanedRequirements(resolved),
    };
  }

  async compare(tierListSlug: string, sub: string | undefined, dto: CompareTierListDto) {
    const { tierList } = await this.access.resolve(tierListSlug, sub, "view");
    const target = { label: tierList.name, slug: tierList.slug, version: tierList.version };

    if (dto.rev !== undefined) {
      const state = await this.history.stateAt(tierList, dto.rev);
      if (!state) throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
      return {
        base: { label: `Version ${dto.rev}`, slug: tierList.slug, version: dto.rev },
        target,
        changes: diffStates(state, toState(tierList)),
      };
    }

    const otherSlug = dto.with ?? tierList.copiedFrom;
    if (!otherSlug)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Pick a list or a version to compare with.",
      });
    const { tierList: other } = await this.access.resolve(otherSlug, sub, "view");
    return {
      base: { label: other.name, slug: other.slug, version: other.version },
      target,
      changes: diffStates(toState(other), toState(tierList)),
    };
  }

  async legality(tierListSlug: string, sub: string | undefined) {
    const { tierList } = await this.access.resolve(tierListSlug, sub, "view");
    return this.legalityReport(tierList);
  }

  async legalityReport(tierList: TierList) {
    const ruleset = tierList.ruleset;
    const notInRuleset: { id: string; name: string; tier?: string }[] = [];
    const listed = new Set<string>();

    for (const [id, entry] of tierList.pokemon) {
      if (!entry.tierId && !entry.banned) continue;
      listed.add(id);
      if (!ruleset.species.get(id))
        notInRuleset.push({
          id,
          name: entry.name,
          tier: tierList.getTierById(entry.tierId)?.name,
        });
    }

    const leftOff = Array.from(ruleset.species)
      .filter((specie) => isTierRow(ruleset, specie.id) && !listed.has(specie.id))
      .map((specie) => ({ id: specie.id, name: specie.name }));

    const placed = [...tierList.pokemon.entries()]
      .filter(([id, entry]) => entry.tierId && ruleset.species.get(id))
      .map(([id]) => new PDZPokemon(id as ID, ruleset));

    let unusedMoves: string[] = [];
    if (tierList.banned.moves.length && !placed.some((p) => p.id === "smeargle")) {
      const learnable = new Set<string>();
      for (const pokemon of placed)
        for (const move of await pokemon.learnset()) learnable.add(move.id);
      unusedMoves = tierList.banned.moves.filter(
        (move) => !learnable.has(toID(move)),
      );
    }

    const placedAbilities = new Set(
      placed.flatMap((pokemon) => Object.values(pokemon.abilities)),
    );
    const unusedAbilities = tierList.banned.abilities.filter(
      (ability) => !placedAbilities.has(ability),
    );

    const counts = new Map<string, number>();
    for (const [, entry] of tierList.pokemon)
      if (entry.tierId && !entry.banned)
        counts.set(entry.tierId, (counts.get(entry.tierId) ?? 0) + 1);

    return {
      format: tierList.format.name,
      ruleset: ruleset.name,
      notInRuleset,
      leftOff,
      unusedBans: { moves: unusedMoves, abilities: unusedAbilities },
      emptyTiers: tierList.tiers
        .filter((tier) => !counts.get(tier.id))
        .map((tier) => tier.name),
      unpricedTiers: tierList.unpricedTiers().map((tier) => tier.name),
    };
  }

  async export(tierListSlug: string, sub: string | undefined) {
    const { tierList } = await this.access.resolve(tierListSlug, sub, "view");
    const byTier = (tierId: string | undefined, banned: boolean) =>
      [...tierList.pokemon.entries()]
        .filter(([, entry]) =>
          banned ? !!entry.banned : entry.tierId === tierId && !entry.banned,
        )
        .map(([id, entry]) => ({
          id,
          name: entry.name,
          ...(entry.notes && { notes: entry.notes }),
          ...(entry.formes?.length && { formes: entry.formes }),
          ...(entry.bannedAbilities?.length && {
            bannedAbilities: entry.bannedAbilities,
          }),
          ...(entry.addons?.length && {
            addons: entry.addons.map((addon) => ({
              name: addon.name,
              cost: addon.cost,
              ...(addon.notes && { notes: addon.notes }),
            })),
          }),
        }));

    return {
      kind: "pokemon-draftzone/tier-list",
      version: 1,
      name: tierList.name,
      description: tierList.description,
      format: tierList.format.name,
      ruleset: tierList.ruleset.name,
      tiers: tierList.tiers.map((tier) => ({
        name: tier.name,
        cost: tier.cost,
        pokemon: byTier(tier.id, false),
      })),
      banned: {
        pokemon: byTier(undefined, true),
        moves: tierList.banned.moves,
        abilities: tierList.banned.abilities,
      },
    };
  }

  async setFeatured(tierListSlug: string, featured: boolean) {
    const tierList = await this.tierListRepo.findById(tierListSlug);
    if (tierList.isTournamentCopy || tierList.visibility !== "public")
      throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
        reason: "Only public lists can be featured.",
      });
    await this.tierListRepo.setFeatured(tierList.id, featured);
    return { featured };
  }

  async setOfficial(tierListSlug: string, official: boolean) {
    const tierList = await this.tierListRepo.findById(tierListSlug);
    if (official && (tierList.isTournamentCopy || tierList.visibility !== "public"))
      throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
        reason: "Only public lists can be official.",
      });
    await this.tierListRepo.setOfficial(tierList.id, official);
    return { official };
  }

  private tierView(
    tierList: TierList,
    withUntiered: boolean,
  ): Promise<TierListView> {
    return this.views.get(
      `${tierList.id}:${withUntiered ? "edit" : "view"}`,
      `${tierList.version}:${tierList.ruleset.name}`,
      () => this.buildTierView(tierList, withUntiered),
    );
  }

  private async buildTierView(
    tierList: TierList,
    withUntiered: boolean,
  ): Promise<TierListView> {
    const ruleset = tierList.ruleset;
    const pool = withUntiered
      ? rulesetScorePool(ruleset)
      : tierListScorePool(tierList);
    const entries = Array.from(tierList.pokemon.entries());
    const toView = ([pokemonId, data]: [string, TierListPokemon]) =>
      this.toPokemonView(
        new PDZPokemon(pokemonId as ID, ruleset),
        data,
        {
          moves: tierList.banned.moves,
          abilities: tierList.bannedAbilitiesFor(pokemonId),
        },
        pool,
      );

    const tiers: TierView[] = await Promise.all(
      tierList.tiers.map(async (tier) => ({
        id: tier.id,
        name: tier.name,
        cost: tier.cost,
        pokemon: await Promise.all(
          entries
            .filter(([, data]) => data.tierId === tier.id && !data.banned)
            .map(toView),
        ),
      })),
    );

    const banned = await Promise.all(
      entries.filter(([, data]) => data.banned).map(toView),
    );

    if (!withUntiered) return { tiers, banned };

    const placed = new Set(
      entries
        .filter(([, data]) => data.banned || tierList.getTierById(data.tierId))
        .map(([pokemonId]) => pokemonId),
    );
    const untiered = Array.from(ruleset.species)
      .filter((specie) => isTierRow(ruleset, specie.id) && !placed.has(specie.id))
      .map((specie) => {
        const draftSpecie = new PDZPokemon(specie.id as ID, ruleset);
        const formes = defaultFormes(ruleset, specie.id);
        return {
          id: specie.id,
          name: specie.name,
          types: draftSpecie.types,
          abilities: Object.values(draftSpecie.abilities),
          bst: draftSpecie.bst,
          scores: getScores(
            scoreEntry(draftSpecie, ruleset.species, tierList.banned.abilities),
            pool,
          ),
          stats: draftSpecie.baseStats,
          ...(formes.length && {
            formes: formes.map((formeId) => ({
              id: formeId,
              name: ruleset.species.get(formeId)?.name ?? formeId,
            })),
          }),
        };
      });

    return { tiers, banned, untiered };
  }

  private async toPokemonView(
    specie: PDZPokemon,
    data: TierListPokemon,
    banned: TierList["banned"],
    pool: ScorePool,
  ): Promise<TierPokemonView> {
    const learnableMoves = await Promise.all(
      banned.moves.map(async (move) => ({
        move,
        canLearn: await specie.canLearn(move),
      })),
    );
    const bannedMoves = learnableMoves
      .filter(({ canLearn }) => canLearn)
      .map(({ move }) => move);
    const bannedAbilities = banned.abilities.filter((ability) =>
      Object.values(specie.abilities).includes(ability),
    );

    return {
      id: specie.id,
      name: data.name,
      types: specie.types,
      abilities: Object.values(specie.abilities),
      bst: specie.bst,
      scores: getScores(
        scoreEntry(specie, specie.ruleset.species, banned.abilities),
        pool,
      ),
      stats: specie.baseStats,
      notes: data.notes,
      ...(data.banned && { draftBanned: true }),
      ...(data.bannedAbilities?.length && {
        bannedAbilities: data.bannedAbilities,
      }),
      ...(data.addons?.length && { addons: data.addons }),
      ...(data.formes?.length && {
        formes: data.formes.map((formeId) => ({
          id: formeId,
          name: specie.ruleset.species.get(formeId)?.name ?? formeId,
        })),
      }),
      ...((bannedMoves.length || bannedAbilities.length) && {
        banned: {
          ...(bannedMoves.length && { moves: bannedMoves }),
          ...(bannedAbilities.length && { abilities: bannedAbilities }),
        },
      }),
    };
  }
}
