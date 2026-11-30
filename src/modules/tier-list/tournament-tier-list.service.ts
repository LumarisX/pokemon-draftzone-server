import { TransactionRunner } from "@core/database/transaction-runner";
import { getFormat } from "@core/data/formats/formats";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { assertCan } from "@modules/tournament/tournament-policy";
import { DraftDocument, DraftEntity } from "@modules/draft/draft.schema";
import { canSeeTeamPicks, picksAreBlind } from "@modules/draft/domain/pick-visibility";
import { getLatestRoster } from "@modules/stage/domain/roster";
import { rosterContext } from "@modules/stage/domain/stage-axis";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Types } from "mongoose";
import { DraftRulesLockService, UnlockInput } from "./draft-rules-lock.service";
import { TierListAccessService } from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierList, upstreamOf } from "./tier-list.domain";
import { TierListRepository } from "./tier-list.repository";
import { TierListService } from "./tier-list.service";
import {
  diffStates,
  emptyState,
  mergeStates,
  TierListState,
  toState,
} from "./tier-list.state";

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

const DRAFT_RUNNING_STATUSES = ["IN_PROGRESS", "PAUSED", "COMPLETED"];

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
      ? await this.tierListRepo.findById(tournament.tierListId).catch(() => null)
      : null;
    return { tournament, current };
  }

  planRequirements(
    tournament: HostedTournament,
    current: TierList | null,
    incoming: { tiers: { id: string; name: string }[] },
  ): { plan: RequirementPlan[]; requirements: { tierId: string; required: number; max?: number }[] } {
    const plan: RequirementPlan[] = [];
    const requirements: { tierId: string; required: number; max?: number }[] = [];
    for (const requirement of tournament.tierRequirements) {
      const tierName = current?.getTierById(requirement.tierId)?.name;
      if (!tierName) continue;
      const match = incoming.tiers.find((tier) => sameName(tier.name, tierName));
      plan.push({
        tierName,
        required: requirement.required,
        ...(requirement.max != null && { max: requirement.max }),
        kept: !!match,
      });
      if (match)
        requirements.push({
          tierId: match.id,
          required: requirement.required,
          ...(requirement.max != null && { max: requirement.max }),
        });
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
    const tierCost = new Map(incoming.tiers.map((tier) => [tier.id, tier.cost]));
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

  async preview(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    fromSlug: string,
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    const { tierList: incoming } = await this.access.resolve(fromSlug, sub, "view");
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
        authorName: incoming.authorName ?? null,
        format: incoming.format.name,
        ruleset: incoming.ruleset.name,
        tierCount: incoming.tiers.length,
      },
      current: current ? { slug: current.slug, name: current.name } : null,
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

    const source = input.tierListSlug
      ? (await this.access.resolve(input.tierListSlug, sub, "view")).tierList
      : null;
    if (input.blank) {
      getFormat(input.blank.format);
      getRuleset(input.blank.ruleset);
    }

    const state = source ? toState(source) : emptyState();
    const { plan, requirements } = this.planRequirements(tournament, current, state);
    const { record: picks } = await this.affectedPicks(
      tournament,
      current,
      state,
      sub,
    );

    const copy = await this.transactions.run(async () => {
      const created = await this.tierListRepo.create({
        name: source?.name ?? input.blank!.name,
        description: source?.description,
        createdBy: sub,
        owner: { kind: "league", leagueId: tournament.leagueId },
        format: source?.format.name ?? input.blank!.format,
        ruleset: source?.ruleset.name ?? input.blank!.ruleset,
        tournament: new Types.ObjectId(tournament.id),
        ...(source && {
          copiedFrom: new Types.ObjectId(upstreamOf(source).id),
          copiedFromVersion: upstreamOf(source).version,
        }),
        state,
      });
      await this.history.recordCreated({
        tierList: created,
        actor: sub,
        actorName: tournament.staffName(sub) ?? undefined,
        kind: "copy",
        summary: source ? `Copied from ${source.name}` : "Started blank",
      });
      await this.tournamentRepo.updateSettings(tournament.id, {
        tierList: new Types.ObjectId(created.id),
        tierRequirements: requirements,
      });
      if (current?.tournamentId === tournament.id)
        await this.tierListRepo.retire(current.id);
      if (source && !source.isTournamentCopy)
        await this.tierListRepo.incrementUseCount(source.id);
      if (unlockedLock)
        await this.lock.recordUnlock(tournament, sub, input.reason);

      await this.logWriter.record(tournament, sub, {
        type: current ? "tier-list.swapped" : "tier-list.attached",
        summary: current
          ? `Replaced the tier list ${current.name} with ${created.name}`
          : `Attached the tier list ${created.name}`,
        target: { kind: "tier-list", id: created.slug, name: created.name },
        before: current ? { slug: current.slug, name: current.name } : undefined,
        after: {
          slug: created.slug,
          name: created.name,
          format: created.format.name,
          ruleset: created.ruleset.name,
        },
        details: {
          ...(source && { source: { slug: source.slug, name: source.name } }),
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
      return created;
    });

    return {
      slug: copy.slug,
      name: copy.name,
      requirements: plan,
      message: current ? "Tier list replaced." : "Tier list attached.",
    };
  }

  async sourceStatus(leagueSlug: string, tournamentSlug: string, sub: string) {
    const { current } = await this.organizerContext(leagueSlug, tournamentSlug, sub);
    if (!current?.copiedFrom) return { source: null };
    const source = await this.tierListRepo.findById(current.copiedFrom).catch(() => null);
    if (!source || !(await this.access.canView(source, sub)))
      return { source: null };

    const base =
      current.copiedFromVersion !== undefined
        ? await this.history.stateAt(source, current.copiedFromVersion)
        : null;
    const merged = mergeStates(base, toState(source), toState(current));
    return {
      source: {
        slug: source.slug,
        name: source.name,
        authorName: source.authorName ?? null,
        version: source.version,
      },
      copiedFromVersion: current.copiedFromVersion ?? null,
      hasBase: !!base,
      behind:
        current.copiedFromVersion === undefined ||
        source.version > current.copiedFromVersion,
      changes: merged.changes,
      conflicts: merged.conflicts,
    };
  }

  async pull(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: UnlockInput & {
      version: number;
      resolutions?: Record<string, "source" | "current">;
    },
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    if (!current?.copiedFrom || current.tournamentId !== tournament.id)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "This tier list has no source to pull from.",
      });
    const source = await this.tierListRepo.findById(current.copiedFrom);
    if (!(await this.access.canView(source, sub)))
      throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);

    const base =
      current.copiedFromVersion !== undefined
        ? await this.history.stateAt(source, current.copiedFromVersion)
        : null;
    const merged = mergeStates(
      base,
      toState(source),
      toState(current),
      input.resolutions,
    );
    if (merged.conflicts.length)
      throw new PDZError(ErrorCodes.TIER_LIST.MERGE_CONFLICT, {
        conflicts: merged.conflicts.map((conflict) => conflict.pokemonId),
      });

    const resolved = await this.access.accessTo(current, sub);
    const saved = await this.tierListService.save(resolved, sub, {
      next: merged.state,
      expectedVersion: input.version,
      kind: "pull",
      reason: input.reason,
      unlocked: input.unlocked,
      logType: "tier-list.pulled",
      summaryPrefix: `Pulled changes from ${source.name}`,
    });
    await this.tierListRepo.setCopiedFromVersion(current.id, source.version);

    return {
      message: "Changes pulled.",
      version: saved.version,
      summary: saved.summary,
    };
  }

  async saveAsPreset(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: { name: string; league?: string },
  ) {
    const { tournament, current } = await this.organizerContext(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    if (!current)
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED);
    const { owner, league } = await this.access.ownerFor(sub, input.league);

    const preset = await this.transactions.run(async () => {
      const created = await this.tierListRepo.create({
        name: input.name.trim(),
        description: current.description,
        createdBy: sub,
        owner,
        format: current.format.name,
        ruleset: current.ruleset.name,
        ...(current.copiedFrom && {
          copiedFrom: new Types.ObjectId(current.copiedFrom),
          copiedFromVersion: current.copiedFromVersion,
        }),
        state: toState(current),
      });
      await this.history.recordCreated({
        tierList: created,
        actor: sub,
        actorName: this.access.actorName({ tierList: created, league }, sub),
        kind: "fork",
        summary: `Saved from ${tournament.name}`,
      });
      return created;
    });

    return { slug: preset.slug, name: preset.name, league: league?.slug ?? null };
  }
}
