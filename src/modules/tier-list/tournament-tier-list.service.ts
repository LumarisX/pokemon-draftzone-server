import { TransactionRunner } from "@core/database/transaction-runner";
import { getFormat } from "@core/data/formats/formats";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { pinOf } from "@modules/tournament/sub-modules/hosted-tournament/tier-list-pin";
import { assertCan } from "@modules/tournament/tournament-policy";
import { DraftDocument, DraftEntity } from "@modules/draft/draft.schema";
import { canSeeTeamPicks, picksAreBlind } from "@modules/draft/domain/pick-visibility";
import { getLatestRoster } from "@modules/stage/domain/roster";
import { rosterContext } from "@modules/stage/domain/stage-axis";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { DraftRulesLockService, UnlockInput } from "./draft-rules-lock.service";
import { TierListAccessService } from "./tier-list-access.service";
import { SavedContent, TierListHistoryService } from "./tier-list-history.service";
import { RevisionKind } from "./tier-list-revision.schema";
import { canEditTierList, TierList } from "./tier-list.domain";
import { TierListMapper } from "./tier-list.mapper";
import { TierListRepository } from "./tier-list.repository";
import { editedState, TierListService } from "./tier-list.service";
import {
  diffStates,
  emptyState,
  TierListState,
  toState,
} from "./tier-list.state";
import {
  TournamentTierListSettingsDto,
  UpdateTournamentTierListDto,
} from "./tournament-tier-list.dto";

export type RequirementPlan = {
  tierName: string;
  required: number;
  max?: number;
  kept: boolean;
};

type PoolSnapshot = {
  _id: Types.ObjectId;
  picksVisibleTo?: "everyone" | "ownTeam";
  status?: string;
};

type EditInput = UnlockInput & { shared?: boolean };

type EditContext = {
  tournament: HostedTournament;
  tierList: TierList;
  unlockedLock: boolean;
};

const DRAFT_RUNNING_STATUSES = ["IN_PROGRESS", "PAUSED", "COMPLETED"];

const NAME_MAX = 100;

export type AffectedPick = {
  team?: string;
  pokemonId: string;
  name: string;
  from: number | null;
  to: number | null;
};

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

@Injectable()
export class TournamentTierListService {
  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly tierListService: TierListService,
    private readonly access: TierListAccessService,
    private readonly history: TierListHistoryService,
    private readonly teamRepo: TeamRepository,
    private readonly logWriter: TournamentLogWriter,
    private readonly transactions: TransactionRunner,
    @InjectModel(DraftEntity.name)
    private readonly draftModel: Model<DraftDocument>,
    private readonly lock: DraftRulesLockService,
  ) {}

  private async organizerContext(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");
    const current = tournament.tierListId
      ? await this.tierListRepo.findForTournament(tournament).catch(() => null)
      : null;
    return { tournament, current };
  }

  private async editContext(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: EditInput,
    changesContent: boolean,
  ): Promise<EditContext> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");
    if (!tournament.tierListId)
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED);
    if (tournament.completed) throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED);

    const tierList = await this.tierListRepo.findById(tournament.tierListId, {
      fresh: true,
    });
    const { access } = await this.access.accessTo(tierList, sub);
    if (!canEditTierList(access))
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);

    const unlockedLock = changesContent
      ? await this.lock.check(tournament, input)
      : false;
    const used = tournament.tierListVersion ?? tierList.version;
    if (changesContent && tierList.version !== used)
      throw new PDZError(ErrorCodes.TIER_LIST.BEHIND, {
        version: used,
        latestVersion: tierList.version,
      });
    if (!input.shared) {
      const shared = await this.access.sharedBeyond(tierList, tournament.id);
      if (shared) throw new PDZError(ErrorCodes.TIER_LIST.SHARED, { shared });
    }
    return { tournament, tierList, unlockedLock };
  }

  private async saveEdit(
    { tournament, tierList, unlockedLock }: EditContext,
    sub: string,
    input: {
      next: TierListState;
      expectedVersion: number;
      kind: RevisionKind;
      reason?: string;
    },
  ): Promise<SavedContent> {
    const saved = await this.history.saveState({
      tierList,
      next: input.next,
      expectedVersion: input.expectedVersion,
      actor: sub,
      kind: input.kind,
    });
    if (tournament.tierListVersion !== saved.version)
      await this.tournamentRepo.updateSettings(tournament.id, {
        tierListPin: pinOf(tierList),
      });
    if (!saved.changes.length) return saved;

    if (unlockedLock)
      await this.lock.recordUnlock(tournament, sub, input.reason);
    await this.logWriter.record(tournament, sub, {
      type: "tier-list.edited",
      summary: saved.summary,
      target: { kind: "tier-list", id: tierList.slug, name: tierList.name },
      details: { version: saved.version, changes: saved.changes },
      reason: input.reason,
    });
    return saved;
  }

  async update(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: UpdateTournamentTierListDto,
  ) {
    const context = await this.editContext(
      leagueSlug,
      tournamentSlug,
      sub,
      dto,
      true,
    );
    const { tournament, tierList } = context;
    const saved = await this.transactions.run(() =>
      this.saveEdit(context, sub, {
        next: editedState(tierList, dto),
        expectedVersion: dto.version ?? tierList.version,
        kind: dto.kind ?? "edit",
        reason: dto.reason,
      }),
    );

    const tierIds = new Set(tierList.tiers.map((tier) => tier.id));
    return {
      message: "Tier list updated successfully",
      version: saved.version,
      summary: saved.summary,
      ...(saved.merged && { merged: true }),
      orphanedRequirements: tournament.tierRequirements.filter(
        (requirement) => !tierIds.has(requirement.tierId),
      ).length,
    };
  }

  async updateSettings(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: TournamentTierListSettingsDto,
  ) {
    if (dto.format !== undefined) getFormat(dto.format);
    if (dto.ruleset !== undefined) getRuleset(dto.ruleset);
    const rulesSent = dto.format !== undefined || dto.ruleset !== undefined;
    const context = await this.editContext(
      leagueSlug,
      tournamentSlug,
      sub,
      dto,
      rulesSent,
    );
    const { tournament, tierList } = context;

    const { updated, version } = await this.transactions.run(async () => {
      const saved = rulesSent
        ? await this.saveEdit(context, sub, {
            next: {
              ...toState(tierList),
              ...(dto.format !== undefined && { format: dto.format }),
              ...(dto.ruleset !== undefined && { ruleset: dto.ruleset }),
            },
            expectedVersion: tierList.version,
            kind: "edit",
            reason: dto.reason,
          })
        : null;
      const updated = await this.tierListRepo.updateSettings(tierList.id, {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.description !== undefined && {
          description: dto.description.trim() || null,
        }),
      });
      return {
        updated,
        version:
          saved?.version ?? tournament.tierListVersion ?? tierList.version,
      };
    });

    return {
      message: "Tier list settings saved.",
      version,
      settings: TierListMapper.toSettingsPayload(updated),
    };
  }

  planRequirements(
    tournament: HostedTournament,
    current: TierList | null,
    incoming: { tiers: { id: string; name: string }[] },
  ): { plan: RequirementPlan[]; requirements: { tierId: string; required: number; max?: number }[] } {
    const plan: RequirementPlan[] = [];
    const requirements: { tierId: string; required: number; max?: number }[] = [];
    const byId = new Map(incoming.tiers.map((tier) => [tier.id, tier]));
    const taken = new Set(
      tournament.tierRequirements
        .map((requirement) => requirement.tierId)
        .filter((tierId) => byId.has(tierId)),
    );
    for (const requirement of tournament.tierRequirements) {
      const tierName = current?.getTierById(requirement.tierId)?.name;
      const match =
        byId.get(requirement.tierId) ??
        incoming.tiers.find(
          (tier) =>
            tierName !== undefined &&
            sameName(tier.name, tierName) &&
            !taken.has(tier.id),
        );
      const label = tierName ?? match?.name;
      if (!label) continue;
      const limits = {
        required: requirement.required,
        ...(requirement.max != null && { max: requirement.max }),
      };
      plan.push({ tierName: label, ...limits, kept: !!match });
      if (!match) continue;
      taken.add(match.id);
      requirements.push({ tierId: match.id, ...limits });
    }
    return { plan, requirements };
  }

  private async poolsOf(tournament: HostedTournament): Promise<PoolSnapshot[]> {
    try {
      const drafts = await this.draftModel
        .find({ tournamentId: tournament.id })
        .select("picksVisibleTo status")
        .lean()
        .exec();
      return drafts.map((draft) => ({
        _id: draft._id,
        picksVisibleTo: draft.picksVisibleTo,
        status: draft.status,
      }));
    } catch {
      return [];
    }
  }

  private async affectedPicks(
    tournament: HostedTournament,
    current: TierList | null,
    incoming: TierListState,
    sub: string,
  ): Promise<{
    draftStarted: boolean;
    preview: AffectedPick[];
    record: AffectedPick[];
  }> {
    const teams = await this.teamRepo.findAllByTournament(tournament.id);
    const pools = await this.poolsOf(tournament);
    const tierCost = new Map(
      incoming.tiers.map((tier) => [tier.id, tier.cost ?? 0]),
    );
    const rosters = rosterContext(tournament);
    const preview: AffectedPick[] = [];
    const record: AffectedPick[] = [];
    let draftStarted = pools.some((pool) =>
      DRAFT_RUNNING_STATUSES.includes(pool.status ?? ""),
    );

    for (const team of teams) {
      const roster = getLatestRoster(team, rosters);
      if (roster.length > 0) draftStarted = true;
      const pool = team.draftId
        ? pools.find((candidate) => candidate._id.equals(team.draftId!))
        : undefined;
      const blind = team.draftId ? !pool || picksAreBlind(pool) : false;
      const organizerMaySee = pool
        ? canSeeTeamPicks(tournament, pool, team, sub)
        : !blind;

      for (const pick of roster) {
        const from = current?.getPokemonCost(pick.id, pick.addons) ?? null;
        const entry = incoming.pokemon[pick.id];
        const addon = pick.addons?.length
          ? entry?.addons?.find((candidate) => candidate.name === pick.addons![0])
          : undefined;
        const to = !entry || entry.banned
          ? null
          : (addon?.cost ?? (entry.tierId ? (tierCost.get(entry.tierId) ?? null) : null));
        if (from === to) continue;
        const affected = {
          pokemonId: pick.id,
          name: entry?.name ?? current?.pokemon.get(pick.id)?.name ?? pick.id,
          from,
          to,
        };
        preview.push(
          organizerMaySee ? { team: team.teamName, ...affected } : affected,
        );
        record.push(blind ? affected : { team: team.teamName, ...affected });
      }
    }
    return { draftStarted, preview, record };
  }

  private async chosenVersion(slug: string, sub: string, version?: number) {
    const { tierList: latest, access } = await this.access.resolve(
      slug,
      sub,
      "view",
    );
    const tierList =
      version === undefined || version === latest.version
        ? latest
        : await this.tierListRepo.findForTournament({
            tierListId: latest.id,
            tierListVersion: version,
          });
    return { tierList, access };
  }

  async preview(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    fromSlug: string,
    version?: number,
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    const { tierList: incoming, access } = await this.chosenVersion(
      fromSlug,
      sub,
      version,
    );
    const incomingState = toState(incoming);
    const { plan } = this.planRequirements(tournament, current, incomingState);
    const { draftStarted, preview: picks } = await this.affectedPicks(
      tournament,
      current,
      incomingState,
      sub,
    );

    return {
      incoming: {
        slug: incoming.slug,
        name: incoming.name,
        version: incoming.version,
        authorName: await this.access.authorOf(incoming),
        format: incoming.format.name,
        ruleset: incoming.ruleset.name,
        tierCount: incoming.tiers.length,
      },
      current: current
        ? { slug: current.slug, name: current.name, version: current.version }
        : null,
      canShareEditing: access === "manage" && !incoming.editableBy,
      changes: diffStates(current ? toState(current) : emptyState(), incomingState),
      legality: await this.tierListService.legalityReport(incoming),
      requirements: plan,
      draftStarted,
      affectedPicks: picks,
    };
  }

  async attach(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: UnlockInput & {
      tierListSlug?: string;
      version?: number;
      organizersCanEdit?: boolean;
      blank?: { name: string; format: string; ruleset: string };
    },
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    if (!input.tierListSlug && !input.blank)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Pick a tier list, or start a blank one.",
      });
    const unlockedLock = await this.lock.check(tournament, input);

    const chosen = input.tierListSlug
      ? await this.chosenVersion(input.tierListSlug, sub, input.version)
      : null;
    if (chosen && input.organizersCanEdit && chosen.access !== "manage")
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    if (!chosen) {
      getFormat(input.blank!.format);
      getRuleset(input.blank!.ruleset);
    }

    const sameList = !!chosen && chosen.tierList.id === current?.id;
    if (sameList && chosen.tierList.version === current?.version)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "The tournament already uses that version.",
      });

    const state = chosen ? toState(chosen.tierList) : emptyState();
    const { plan, requirements } = this.planRequirements(tournament, current, state);
    const { record: picks } = await this.affectedPicks(
      tournament,
      current,
      state,
      sub,
    );

    const used = await this.transactions.run(async () => {
      const tierList =
        chosen?.tierList ??
        (await this.createFor(tournament, sub, {
          name: input.blank!.name,
          format: input.blank!.format,
          ruleset: input.blank!.ruleset,
          state,
          kind: "create",
          summary: "Started blank",
        }));
      if (chosen && input.organizersCanEdit)
        await this.tierListRepo.updateSettings(tierList.id, {
          editableBy: tournament.leagueId,
        });
      await this.tournamentRepo.updateSettings(tournament.id, {
        tierList: new Types.ObjectId(tierList.id),
        tierListPin: pinOf(tierList),
        tierRequirements: requirements,
      });
      if (!sameList) await this.tierListRepo.incrementUseCount(tierList.id);
      if (unlockedLock)
        await this.lock.recordUnlock(tournament, sub, input.reason);

      await this.logWriter.record(tournament, sub, {
        type: sameList
          ? "tier-list.updated"
          : current
            ? "tier-list.swapped"
            : "tier-list.attached",
        summary: sameList
          ? `Changed the tier list from version ${current!.version} to version ${tierList.version}`
          : current
            ? `Replaced the tier list ${current.name} with ${tierList.name}`
            : `Attached the tier list ${tierList.name}`,
        target: { kind: "tier-list", id: tierList.slug, name: tierList.name },
        before: current
          ? { slug: current.slug, name: current.name, version: current.version }
          : undefined,
        after: {
          slug: tierList.slug,
          name: tierList.name,
          version: tierList.version,
          format: tierList.format.name,
          ruleset: tierList.ruleset.name,
        },
        details: {
          requirementsKept: plan
            .filter((entry) => entry.kept)
            .map((entry) => entry.tierName),
          requirementsCleared: plan
            .filter((entry) => !entry.kept)
            .map((entry) => entry.tierName),
          affectedPicks: picks,
          ...(current && { changes: diffStates(toState(current), state) }),
        },
        reason: input.reason,
      });
      return tierList;
    });

    return {
      slug: used.slug,
      name: used.name,
      version: used.version,
      requirements: plan,
      message: sameList
        ? `Now using version ${used.version}.`
        : current
          ? "Tier list replaced."
          : "Tier list attached.",
    };
  }

  async copy(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: { version?: number } = {},
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    if (!current)
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED);
    if (tournament.completed) throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED);
    if (input.version !== undefined && input.version !== current.version)
      throw new PDZError(ErrorCodes.TIER_LIST.STALE);

    const copy = await this.transactions.run(async () => {
      const created = await this.createFor(tournament, sub, {
        name: `${tournament.name} Tier List`.slice(0, NAME_MAX),
        description: current.description,
        format: current.format.name,
        ruleset: current.ruleset.name,
        copiedFrom: new Types.ObjectId(current.id),
        copiedFromVersion: current.version,
        state: toState(current),
        kind: "copy",
        summary: `Copied from ${current.name}`,
      });
      await this.tournamentRepo.updateSettings(tournament.id, {
        tierList: new Types.ObjectId(created.id),
        tierListPin: pinOf(created),
      });
      await this.tierListRepo.incrementForkCount(current.id);
      await this.tierListRepo.incrementUseCount(created.id);
      await this.logWriter.record(tournament, sub, {
        type: "tier-list.copied",
        summary: `Made ${created.name}, a copy of ${current.name}, for this tournament`,
        target: { kind: "tier-list", id: created.slug, name: created.name },
        before: { slug: current.slug, name: current.name, version: current.version },
        after: { slug: created.slug, name: created.name, version: created.version },
      });
      return created;
    });

    return { slug: copy.slug, name: copy.name, version: copy.version };
  }

  private async createFor(
    tournament: HostedTournament,
    sub: string,
    input: {
      name: string;
      description?: string;
      format: string;
      ruleset: string;
      copiedFrom?: Types.ObjectId;
      copiedFromVersion?: number;
      state: TierListState;
      kind: RevisionKind;
      summary: string;
    },
  ): Promise<TierList> {
    const { kind, summary, ...list } = input;
    const created = await this.tierListRepo.create({
      ...list,
      createdBy: sub,
      owner: sub,
      editableBy: tournament.leagueId,
    });
    await this.history.recordCreated({
      tierList: created,
      actor: sub,
      kind,
      summary,
    });
    return created;
  }
}
