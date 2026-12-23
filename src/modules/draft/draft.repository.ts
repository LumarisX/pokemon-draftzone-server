import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { TierList } from "@modules/tier-list/tier-list.domain";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { DraftDocument, DraftEntity } from "./draft.schema";
import {
  DraftPositions,
  resolveStandingsRules,
} from "@modules/stage/domain/scoring";
import {
  getDraftOrder,
  isPreDraftStatus,
  seatLateTeams,
} from "./domain/pick-order";
import { PoolRules, storedRules } from "./domain/pool-rules";

export type { PopulatedTeam } from "@modules/team/team.repository";

export type PopulatedTournament = HostedTournament & {
  tierList: TierList;
};

export type PopulatedDraft = DraftDocument & {
  teams: PopulatedTeam[];
};

@Injectable()
export class DraftRepository {
  constructor(
    @InjectModel(DraftEntity.name)
    private readonly draftModel: Model<DraftDocument>,
    private readonly teamRepo: TeamRepository,
    private readonly hostedTournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
  ) {}

  async findTournamentOnly(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<HostedTournament> {
    const tournament = await this.hostedTournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    tournament.requireTierList("draft");
    return tournament;
  }

  async findTournament(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<PopulatedTournament> {
    const tournament = await this.findTournamentOnly(leagueSlug, tournamentSlug);
    const tierList = await this.tierListRepo.findForTournament(tournament);
    return Object.assign(tournament, { tierList }) as PopulatedTournament;
  }

  async findDraft(
    tournament: PopulatedTournament,
    poolSlug: string,
  ): Promise<PopulatedDraft> {
    const draft = await this.draftModel
      .findOne({ tournamentId: tournament.id, slug: poolSlug })
      .exec();

    if (!draft)
      throw new PDZError(ErrorCodes.TOURNAMENT.POOL_NOT_FOUND, {
        poolSlug,
        tournamentSlug: tournament.slug,
      });

    const teams = await this.teamRepo.findAllByDraft(draft._id);
    return Object.assign(draft, { teams }) as PopulatedDraft;
  }

  async findPopulatedById(
    draftId: Types.ObjectId | string,
  ): Promise<PopulatedDraft> {
    const draft = await this.draftModel.findById(draftId).exec();
    if (!draft)
      throw new PDZError(ErrorCodes.DRAFT.NOT_FOUND, {
        draftId: draftId.toString(),
      });

    const teams = await this.teamRepo.findAllByDraft(draft._id);
    return Object.assign(draft, { teams }) as PopulatedDraft;
  }

  async findById(
    draftId: Types.ObjectId | string,
  ): Promise<DraftDocument | null> {
    return this.draftModel.findById(draftId).exec();
  }

  async findRunningTimed(): Promise<DraftDocument[]> {
    return this.draftModel
      .find({
        status: "IN_PROGRESS",
        sequentialTurns: true,
        noTimer: { $ne: true },
      })
      .exec();
  }

  async findDueReveals(now: Date): Promise<DraftDocument[]> {
    return this.draftModel
      .find({
        status: "PRE_DRAFT",
        orderDrawnAt: null,
        orderRevealAt: { $ne: null, $lte: now },
      })
      .select("_id")
      .exec();
  }

  async findDueStarts(
    tournamentIds: Types.ObjectId[],
    now: Date,
  ): Promise<DraftDocument[]> {
    if (!tournamentIds.length) return [];
    return this.draftModel
      .find({
        tournamentId: { $in: tournamentIds },
        status: "PRE_DRAFT",
        draftStart: { $ne: null, $lte: now },
      })
      .select("_id tournamentId")
      .exec();
  }

  async seatLateTeams(
    draftIds: (Types.ObjectId | string)[],
  ): Promise<{ pool: DraftDocument; team: PopulatedTeam; position: number }[]> {
    if (!draftIds.length) return [];
    const pools = await this.draftModel
      .find({
        _id: { $in: draftIds },
        status: "PRE_DRAFT",
        orderDrawnAt: { $ne: null },
      })
      .exec();
    const placed: { pool: DraftDocument; team: PopulatedTeam; position: number }[] = [];
    for (const pool of pools) {
      const teams = await this.teamRepo.findAllByDraft(pool._id);
      const before = pool.teamOrder.map(String);
      const { order, seated } = seatLateTeams(
        before,
        teams.map((team) => team._id.toString()),
      );
      if (order.join() === before.join()) continue;
      pool.teamOrder = order.map((id) => new Types.ObjectId(id));
      await pool.save();
      const byId = new Map(teams.map((team) => [team._id.toString(), team]));
      for (const { id, position } of seated)
        placed.push({ pool, team: byId.get(id)!, position });
    }
    return placed;
  }

  async findManyByIds(
    draftIds: (Types.ObjectId | string)[],
  ): Promise<DraftDocument[]> {
    return this.draftModel.find({ _id: { $in: draftIds } }).exec();
  }

  async findAllByTournament(
    tournamentId: Types.ObjectId | string,
  ): Promise<DraftDocument[]> {
    return this.draftModel.find({ tournamentId }).exec();
  }

  async draftPositions(tournament: HostedTournament): Promise<DraftPositions> {
    const { tiebreakers } = resolveStandingsRules(tournament);
    if (!tiebreakers.includes("laterDraftPosition")) return new Map();
    const pools = (await this.findAllByTournament(tournament.id)).filter(
      (pool) => pool.sequentialTurns && !isPreDraftStatus(pool.status),
    );
    const orders = await Promise.all(
      pools.map(async (pool) => {
        const teams = await this.teamRepo.findAllByDraft(pool._id);
        const order = getDraftOrder(
          Object.assign(pool, { teams }) as PopulatedDraft,
        );
        return order.map(
          (team, index) =>
            [
              team._id.toString(),
              { pool: pool._id.toString(), position: index + 1 },
            ] as const,
        );
      }),
    );
    return new Map(orders.flat());
  }

  async findAllByTournaments(
    tournamentIds: (Types.ObjectId | string)[],
  ): Promise<DraftDocument[]> {
    if (tournamentIds.length === 0) return [];
    return this.draftModel
      .find({ tournamentId: { $in: tournamentIds } })
      .select("tournamentId status slug draftStart")
      .exec();
  }

  async findPoolsOfTeams(
    teams: readonly ({ draftId?: Types.ObjectId | null } | null | undefined)[],
  ): Promise<DraftDocument[]> {
    const ids = [
      ...new Set(
        teams.flatMap((team) => (team?.draftId ? [team.draftId.toString()] : [])),
      ),
    ];
    if (ids.length === 0) return [];
    return this.draftModel
      .find({ _id: { $in: ids } })
      .select("name status playingAt")
      .exec();
  }

  async markPlaying(
    draftIds: readonly (Types.ObjectId | string)[],
    at: Date,
  ): Promise<void> {
    if (draftIds.length === 0) return;
    await this.draftModel
      .updateMany(
        { _id: { $in: draftIds }, playingAt: null },
        { $set: { playingAt: at } },
      )
      .exec();
  }

  async clearChannelsByTournament(
    tournamentId: Types.ObjectId | string,
  ): Promise<void> {
    await this.draftModel
      .updateMany({ tournamentId }, { $unset: { channelId: "" } })
      .exec();
  }

  async countByTournament(
    tournamentId: Types.ObjectId | string,
  ): Promise<number> {
    return this.draftModel.countDocuments({ tournamentId }).exec();
  }

  async create({
    tournamentId,
    name,
    rules,
  }: {
    tournamentId: Types.ObjectId | string;
    name: string;
    rules: PoolRules;
  }): Promise<DraftDocument> {
    return this.draftModel.create({
      tournamentId: new Types.ObjectId(tournamentId.toString()),
      name,
      ...storedRules(rules),
    });
  }

  async savePoolRules(
    tournamentId: Types.ObjectId | string,
    rules: PoolRules,
    window: { draftStart?: Date | null; draftEnd?: Date | null } = {},
  ): Promise<void> {
    await this.hostedTournamentRepo.updateSettings(tournamentId, {
      poolRules: storedRules(rules),
      ...window,
    });
  }

  async delete(draftId: Types.ObjectId | string): Promise<void> {
    await this.draftModel.deleteOne({ _id: draftId }).exec();
  }

  async findTeamInDraftOrThrow(
    draft: PopulatedDraft,
    teamId: string,
  ): Promise<PopulatedTeam> {
    const team = draft.teams.find(
      (candidate: PopulatedTeam) => candidate._id.toString() === teamId,
    );
    if (!team)
      throw new PDZError(ErrorCodes.TEAM.NOT_IN_POOL, {
        teamId,
        poolSlug: draft.slug,
      });
    return team;
  }
}
