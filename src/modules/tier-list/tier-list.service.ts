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
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { can } from "@modules/tournament/tournament-policy";
import { Injectable } from "@nestjs/common";
import { ID, toID } from "@pkmn/data";
import { Types } from "mongoose";
import { DraftRulesLockService } from "./draft-rules-lock.service";
import {
  OrganizerLeague,
  ResolvedTierList,
  TierListAccessService,
} from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import {
  MAX_SAVED_TIER_LISTS,
  TierListSaveRepository,
} from "./tier-list-save.repository";
import {
  BrowseTierListsDto,
  CompareTierListDto,
  CreateTierListDto,
  ForkTierListDto,
  UpdateTierListDto,
  UpdateTierListSettingsDto,
} from "./tier-list.dto";
import {
  canEditTierList,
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
  cost?: number;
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
    owner: "",
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format,
    ruleset,
  });
  draft.applyTierUpdate(tiers, banned, listBans);
  return toState(draft);
}

export function editedState(
  tierList: TierList,
  dto: UpdateTierListDto,
): TierListState {
  const working = cloneTierList(tierList);
  working.applyTierUpdate(
    dto.tiers as ClientTierInput[],
    (dto.banned ?? []) as ClientTierPokemonInput[],
    { moves: dto.bannedMoves, abilities: dto.bannedAbilities },
  );
  return toState(working);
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
    private readonly transactions: TransactionRunner,
    private readonly lock: DraftRulesLockService,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly saves: TierListSaveRepository,
  ) {}

  async getTierList(
    tierListSlug: string,
    sub: string | undefined,
    edit: boolean,
  ) {
    return this.payloadFor(
      await this.access.resolve(tierListSlug, sub, edit ? "edit" : "view"),
      sub,
      edit,
    );
  }

  async getForTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
    edit = false,
  ) {
    const resolved = await this.access.resolveForTournament(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    if (
      edit &&
      !(
        can(resolved.tournament!, sub, "manageSettings") &&
        canEditTierList(resolved.access)
      )
    )
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    return this.payloadFor(resolved, sub, edit);
  }

  async legalityForTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const { tierList } = await this.access.resolveForTournament(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    return this.legalityReport(tierList);
  }

  async exportForTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const { tierList } = await this.access.resolveForTournament(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    return this.exportOf(tierList);
  }

  async settingsForTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const { tierList, access } = await this.access.resolveForTournament(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    return { ...TierListMapper.toSettingsPayload(tierList), access };
  }

  private async payloadFor(
    resolved: ResolvedTierList,
    sub: string | undefined,
    edit: boolean,
  ) {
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
    const sourceVisible =
      !!source && (await this.access.accessTo(source, sub)).access !== "none";
    const editable = canEditTierList(access);

    return {
      slug: tierList.slug,
      description: tournament ? undefined : tierList.description,
      authorName: await this.access.authorOf(tierList),
      editableBy:
        league && editable
          ? { slug: league.slug, name: league.name }
          : null,
      usedBy: tournament
        ? []
        : ((await this.access.visibleTournamentsUsing([tierList.id], sub)).get(
            tierList.id,
          ) ?? []),
      saved:
        !tournament &&
        access === "view" &&
        (await this.saves.savedBy(sub)).has(tierList.id),
      visibility: tierList.visibility,
      tags: tierList.tags,
      featured: tierList.featured,
      official: tierList.official,
      version: tierList.version,
      forkCount: tierList.forkCount,
      useCount: tierList.useCount,
      updatedAt: tierList.updatedAt ?? null,
      access,
      locked:
        !!tournament &&
        !tournament.completed &&
        (await this.lock.isLocked(tournament)),
      copiedFrom: !tierList.copiedFrom
        ? null
        : sourceVisible
          ? {
              slug: source.slug,
              name: source.name,
              authorName: await this.access.authorOf(source),
            }
          : { slug: null, name: null, authorName: null },
      tournament: tournament
        ? {
            name: tournament.name,
            leagueSlug: tournament.leagueSlug,
            tournamentSlug: tournament.slug,
            completed: tournament.completed,
            latestVersion: access === "none" ? null : tierList.latestVersion,
            behind:
              access !== "none" && tierList.latestVersion > tierList.version,
            shared:
              editable && can(tournament, sub, "manageSettings")
                ? await this.access.sharedBeyond(tierList, tournament.id)
                : null,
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
    const resolved = await this.access.resolve(tierListSlug, sub, "edit", {
      fresh: true,
    });
    const { tierList } = resolved;

    const ownerOnly =
      dto.visibility !== undefined ||
      dto.tags !== undefined ||
      dto.editableBy !== undefined;
    if (ownerOnly && resolved.access !== "manage")
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    const organizers =
      dto.editableBy === undefined
        ? undefined
        : await this.access.leagueRunBy(sub, dto.editableBy);

    if (dto.format !== undefined) getFormat(dto.format);
    if (dto.ruleset !== undefined) getRuleset(dto.ruleset);

    const rulesChanged =
      (dto.format !== undefined && dto.format !== tierList.format.name) ||
      (dto.ruleset !== undefined && dto.ruleset !== tierList.ruleset.name);
    const updated = await this.transactions.run(async () => {
      if (rulesChanged)
        await this.history.saveState({
          tierList,
          next: {
            ...toState(tierList),
            ...(dto.format !== undefined && { format: dto.format }),
            ...(dto.ruleset !== undefined && { ruleset: dto.ruleset }),
          },
          expectedVersion: tierList.version,
          actor: sub,
          kind: "edit",
        });
      return this.tierListRepo.updateSettings(tierList.id, {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.description !== undefined && {
          description: dto.description.trim() || null,
        }),
        ...(dto.tags !== undefined && { tags: normalizeTags(dto.tags) }),
        ...(dto.visibility !== undefined && { visibility: dto.visibility }),
        ...(organizers !== undefined && { editableBy: organizers?.id ?? null }),
      });
    });

    return {
      message: "Tier list settings saved.",
      version: updated.version,
      settings: TierListMapper.toSettingsPayload(updated),
    };
  }

  async browse(dto: BrowseTierListsDto, sub: string | undefined) {
    const scope = dto.scope ?? "public";
    if (scope !== "public" && scope !== "featured" && !sub) {
      throw new PDZError(ErrorCodes.AUTH.UNAUTHORIZED);
    }

    const limit = dto.limit ?? 24;
    const skip = dto.skip ?? 0;
    const [managed, savedIds] = await Promise.all([
      this.access.managedLeagues(sub),
      this.saves.savedBy(sub),
    ]);
    const { rows, total } = await this.tierListRepo.browse({
      sub,
      leagueRoles: new Map(
        [...managed].map(([id, league]) => [id, league.role]),
      ),
      savedIds,
      scope,
      query: dto.q,
      format: dto.format,
      ruleset: dto.ruleset,
      tag: dto.tag,
      pokemon: dto.pokemon,
      official: dto.official === "true",
      officialFirst: dto.officialFirst === "true",
      featuredFirst: dto.featuredFirst === "true",
      sort: dto.sort ?? "updated",
      limit,
      skip,
    });

    const [named, using] = await Promise.all([
      this.withNames(rows, managed),
      scope === "mine" || scope === "leagues"
        ? this.access.visibleTournamentsUsing(
            rows.map((row) => row.id),
            sub,
          )
        : null,
    ]);

    return {
      tierLists: named.map((row) => ({
        ...row,
        saved: row.access === "view" && savedIds.has(row.id),
        ...(using && { usedBy: using.get(row.id) ?? [] }),
      })),
      total,
      limit,
      skip,
    };
  }

  private async withNames(
    rows: TierListSummary[],
    managed: Map<string, OrganizerLeague>,
  ) {
    const missing = rows.flatMap((row) =>
      row.editableBy && canEditTierList(row.access) && !managed.has(row.editableBy)
        ? [row.editableBy]
        : [],
    );
    const fetched = missing.length
      ? await this.access.leaguesById(missing)
      : new Map<string, OrganizerLeague>();
    const people = await this.access.displayNamesFor(
      rows.flatMap((row) => (row.owner ? [row.owner] : [])),
    );
    return rows.map(({ owner, editableBy, ...row }) => {
      const league =
        editableBy && canEditTierList(row.access)
          ? (managed.get(editableBy) ?? fetched.get(editableBy))
          : undefined;
      return {
        ...row,
        authorName: owner ? people.get(owner) : undefined,
        editableBy: league ? { slug: league.slug, name: league.name } : null,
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
    const league = await this.access.leagueRunBy(sub, dto.editableBy);

    const created = await this.transactions.run(async () => {
      const tierList = await this.tierListRepo.create({
        name: dto.name.trim(),
        description: dto.description?.trim() || undefined,
        createdBy: sub,
        owner: sub,
        editableBy: league?.id,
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
    };
  }

  async fork(tierListSlug: string, dto: ForkTierListDto, sub: string) {
    const { tierList: source } = await this.access.resolve(tierListSlug, sub, "view");
    const league = await this.access.leagueRunBy(sub, dto.editableBy);

    const created = await this.transactions.run(async () => {
      const tierList = await this.tierListRepo.create({
        name: dto.name?.trim() || `${source.name} (copy)`,
        description: source.description,
        createdBy: sub,
        owner: sub,
        editableBy: league?.id,
        format: source.format.name,
        ruleset: source.ruleset.name,
        tags: source.tags,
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
    };
  }

  async saveForLater(tierListSlug: string, sub: string) {
    const { tierList, access } = await this.access.resolve(tierListSlug, sub, "view");
    if (access !== "view")
      throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
        reason: "This list is already in Your Tier Lists.",
      });
    const saved = await this.saves.savedBy(sub);
    if (!saved.has(tierList.id)) {
      if (saved.size >= MAX_SAVED_TIER_LISTS)
        throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
          reason: `You can save up to ${MAX_SAVED_TIER_LISTS} lists.`,
        });
      await this.saves.save(sub, tierList.id);
    }
    return { saved: true };
  }

  async unsave(tierListSlug: string, sub: string) {
    const tierList = await this.tierListRepo
      .findById(tierListSlug)
      .catch(() => null);
    if (tierList) await this.saves.unsave(sub, tierList.id);
    return { saved: false };
  }

  async remove(tierListSlug: string, sub: string) {
    const { tierList, access } = await this.access.resolve(tierListSlug, sub, "view");
    if (access !== "manage")
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    await this.transactions.run(async () => {
      await this.saves.deleteForTierList(tierList.id);
      if (await this.tournamentRepo.isTierListUsed(tierList.id)) {
        await this.tierListRepo.hide(tierList.id);
        return;
      }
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
    const { tierList } = await this.access.resolve(tierListSlug, sub, "edit", {
      fresh: true,
    });

    const saved = await this.transactions.run(() =>
      this.history.saveState({
        tierList,
        next: editedState(tierList, dto),
        expectedVersion: dto.version ?? tierList.version,
        actor: sub,
        kind: dto.kind ?? "edit",
      }),
    );

    return {
      message: "Tier list updated successfully",
      version: saved.version,
      summary: saved.summary,
      ...(saved.merged && { merged: true }),
    };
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
    input: { version: number },
  ) {
    const { tierList } = await this.access.resolve(tierListSlug, sub, "edit", {
      fresh: true,
    });
    const revision = await this.history.revision(tierList.id, version);
    const saved = await this.transactions.run(() =>
      this.history.saveState({
        tierList,
        next: revision.state,
        expectedVersion: input.version,
        actor: sub,
        kind: "revert",
        restoredFrom: version,
      }),
    );
    return {
      message: `Restored version ${version}.`,
      version: saved.version,
    };
  }

  async compare(tierListSlug: string, sub: string | undefined, dto: CompareTierListDto) {
    const { tierList: latest } = await this.access.resolve(tierListSlug, sub, "view");
    const tierList =
      dto.at === undefined
        ? latest
        : await this.tierListRepo.findForTournament({
            tierListId: latest.id,
            tierListVersion: dto.at,
          });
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
    return this.exportOf(tierList);
  }

  private exportOf(tierList: TierList) {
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
    if (tierList.visibility !== "public")
      throw new PDZError(ErrorCodes.TIER_LIST.INVALID_DATA, {
        reason: "Only public lists can be featured.",
      });
    await this.tierListRepo.setFeatured(tierList.id, featured);
    return { featured };
  }

  async setOfficial(tierListSlug: string, official: boolean) {
    const tierList = await this.tierListRepo.findById(tierListSlug);
    if (official && tierList.visibility !== "public")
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
      `${tierList.id}@${tierList.version}:${withUntiered ? "edit" : "view"}`,
      tierList.ruleset.name,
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
