import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { shareInRequest, takeFromRequest } from "@core/request/request-handoff";
import { CoachRepository } from "@modules/coach/coach.repository";
import { StoredPoolRules } from "@modules/draft/domain/pool-rules";
import { LiveRoundSet } from "@modules/stage/domain/round-start";
import { LeagueMembers } from "@modules/league/league-access";
import { LeagueRepository } from "@modules/league/league.repository";
import { LeagueDocument } from "@modules/league/league.schema";
import { StageRepository } from "@modules/stage/stage.repository";
import { StageDocument } from "@modules/stage/stage.schema";
import { TeamRepository } from "@modules/team/team.repository";
import {
  TierListDocument,
  TierListEntity,
} from "@modules/tier-list/tier-list.schema";
import {
  phasesBefore,
  TournamentPhase,
} from "@modules/tournament/tournament-phase";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";
import { DISCORD_CHANNEL_KEYS } from "./discord-channels";
import { HostedTournament, TournamentRule } from "./hosted-tournament.domain";
import {
  HostedTournamentMapper,
  tournamentLeague,
  TournamentTierListMeta,
} from "./hosted-tournament.mapper";
import {
  HostedTournamentDocument,
  HostedTournamentEntity,
  TournamentVisibility,
} from "./hosted-tournament.schema";
import type { RulesShown } from "./rules-page";
import { TierListPin, tierListMetas } from "./tier-list-pin";
import { tournamentReadCache } from "./tournament-read-cache";

export type TournamentAudience = {
  league: LeagueMembers;
  leagueName: string;
  tournamentId: string;
  tournamentName: string;
  phase: TournamentPhase;
  visibility: TournamentVisibility;
  viewers: string[];
};

type TournamentRecord = {
  league: LeagueDocument;
  doc: HostedTournamentDocument;
};

type GatedFields = Pick<
  HostedTournamentEntity,
  "name" | "phase" | "visibility" | "viewers"
> & { _id: Types.ObjectId };

function recordKey(leagueSlug: string, tournamentSlug: string): string {
  return `tournament:${JSON.stringify([leagueSlug, tournamentSlug])}`;
}

function phaseIn(phases: readonly TournamentPhase[]) {
  return phases.includes("setup")
    ? { $or: [{ phase: { $in: phases } }, { phase: null }] }
    : { phase: { $in: phases } };
}

const DISCORD_CHANNELS_UNSET = {
  ...Object.fromEntries(
    DISCORD_CHANNEL_KEYS.map((key) => [`discordSettings.${key}`, ""]),
  ),
  "poolRules.channelId": "",
};

@Injectable()
export class HostedTournamentRepository {
  private readonly readCache = tournamentReadCache;

  constructor(
    @InjectModel(HostedTournamentEntity.name)
    private readonly hostedTournamentModel: Model<HostedTournamentDocument>,
    @InjectModel(TierListEntity.name)
    private readonly tierListModel: Model<TierListDocument>,
    private readonly stageRepo: StageRepository,
    private readonly leagueRepo: LeagueRepository,
    private readonly coachRepo: CoachRepository,
    private readonly teamRepo: TeamRepository,
  ) {}

  async findBySlug(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<HostedTournament> {
    const { doc, league, stages, meta } = await this.loadBySlug(
      leagueSlug,
      tournamentSlug,
    );
    return HostedTournamentMapper.fromDatabase(doc, league, stages, meta);
  }

  async findBySlugCached(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<HostedTournament> {
    const key = JSON.stringify([leagueSlug, tournamentSlug]);
    const hit = this.readCache.get(key);
    if (hit)
      return HostedTournamentMapper.fromDatabase(
        this.hostedTournamentModel.hydrate(hit.doc),
        hit.league,
        hit.stages.map((stage) => this.stageRepo.hydrate(stage)),
        hit.meta,
      );

    const { doc, league, stages, meta } = await this.loadBySlug(
      leagueSlug,
      tournamentSlug,
    );
    this.readCache.set(key, {
      doc: doc.toObject(),
      league: tournamentLeague(league),
      stages: stages.map((stage) => stage.toObject()),
      meta,
    });
    return HostedTournamentMapper.fromDatabase(doc, league, stages, meta);
  }

  private async loadBySlug(leagueSlug: string, tournamentSlug: string) {
    const checked = await takeFromRequest<TournamentRecord | null>(
      recordKey(leagueSlug, tournamentSlug),
    );
    const { doc, league } =
      checked ?? (await this.loadRecord(leagueSlug, tournamentSlug));
    const [stages, meta] = await Promise.all([
      this.resolveStages(doc.stages),
      this.resolveTierListMeta(doc),
    ]);
    return { doc, league, stages, meta };
  }

  private async loadRecord(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<TournamentRecord> {
    const [league, doc] = await Promise.all([
      this.leagueRepo.findBySlug(leagueSlug),
      this.hostedTournamentModel
        .findOne({ slug: { $eq: tournamentSlug } })
        .exec(),
    ]);
    if (!doc || !league._id.equals(doc.league))
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, { tournamentSlug });
    return { league, doc };
  }

  private shareRecord(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<TournamentRecord | null> {
    return shareInRequest(recordKey(leagueSlug, tournamentSlug), () =>
      nullIfNotFound(this.loadRecord(leagueSlug, tournamentSlug)),
    );
  }

  async findRulesBySlug(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<TournamentRule[]> {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const doc = await this.hostedTournamentModel
      .findOne(
        { slug: { $eq: tournamentSlug }, league: league._id },
        { rules: 1 },
      )
      .lean()
      .exec();
    if (!doc)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, { tournamentSlug });
    return (doc.rules ?? []).map(
      ({ title, body, topic }) => new TournamentRule({ title, body, topic }),
    );
  }

  async isCompleted(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<boolean> {
    const record = await this.shareRecord(leagueSlug, tournamentSlug);
    return !!record?.doc.completedAt || record?.doc.archived === true;
  }

  async findGatedAudience(
    leagueSlug: string,
    tournamentSlug: string,
    options: { gateOnly?: boolean } = {},
  ): Promise<TournamentAudience | null> {
    const record = options.gateOnly
      ? await this.findGatedFields(leagueSlug, tournamentSlug)
      : await this.shareRecord(leagueSlug, tournamentSlug);
    if (!record) return null;
    const { league, doc } = record;
    const inSetup = (doc.phase ?? "setup") === "setup";
    if (!inSetup && doc.visibility !== "private") return null;
    return {
      league,
      leagueName: league.name,
      tournamentId: doc._id.toString(),
      tournamentName: doc.name,
      phase: doc.phase ?? "setup",
      visibility: doc.visibility ?? "public",
      viewers: (doc.viewers ?? []).map((viewer) => viewer.sub),
    };
  }

  private async findGatedFields(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<{ league: LeagueDocument; doc: GatedFields } | null> {
    const [league, doc] = await Promise.all([
      nullIfNotFound(this.leagueRepo.findBySlug(leagueSlug)),
      this.hostedTournamentModel
        .findOne(
          { slug: { $eq: tournamentSlug } },
          { league: 1, name: 1, phase: 1, visibility: 1, viewers: 1 },
        )
        .lean()
        .exec(),
    ]);
    if (!league || !doc || !league._id.equals(doc.league)) return null;
    return { league, doc };
  }

  async addViewer(tournamentId: string, sub: string): Promise<void> {
    await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId, "viewers.sub": { $ne: sub } },
        { $push: { viewers: { sub, at: new Date() } } },
      )
      .exec();
  }

  async findFinishedIds(
    tournamentIds: (Types.ObjectId | string)[],
  ): Promise<Set<string>> {
    if (tournamentIds.length === 0) return new Set();
    const docs = await this.hostedTournamentModel
      .find(
        {
          _id: { $in: tournamentIds },
          $or: [{ completedAt: { $ne: null } }, { archived: true }],
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    return new Set(docs.map((doc) => doc._id.toString()));
  }

  async markFirstResult(
    tournamentId: Types.ObjectId | string,
    at: Date,
  ): Promise<void> {
    await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId, firstResultAt: null },
        { $set: { firstResultAt: at } },
      )
      .exec();
  }

  async findFirstResultAt(
    tournamentId: Types.ObjectId | string,
  ): Promise<Date | null> {
    const doc = await this.hostedTournamentModel
      .findById(tournamentId, { firstResultAt: 1 })
      .lean()
      .exec();
    return doc?.firstResultAt ?? null;
  }

  async findById(
    tournamentId: Types.ObjectId | string,
  ): Promise<HostedTournament> {
    const doc = await this.hostedTournamentModel.findById(tournamentId).exec();
    if (!doc)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, {
        tournamentId: tournamentId.toString(),
      });
    const league = await this.leagueRepo.findById(doc.league);
    const [stages, tierListMeta] = await Promise.all([
      this.resolveStages(doc.stages),
      this.resolveTierListMeta(doc),
    ]);
    return HostedTournamentMapper.fromDatabase(
      doc,
      league,
      stages,
      tierListMeta,
    );
  }

  async create(
    tournament: Partial<HostedTournamentEntity>,
  ): Promise<HostedTournamentDocument> {
    const [doc] = await this.hostedTournamentModel.create([tournament]);
    return doc;
  }

  async findPlainInLeague(
    leagueId: Types.ObjectId,
    tournamentSlug: string,
  ): Promise<HostedTournamentEntity | null> {
    return this.hostedTournamentModel
      .findOne({ league: leagueId, slug: { $eq: tournamentSlug } })
      .lean<HostedTournamentEntity>()
      .exec();
  }

  async countActiveInLeagues(leagueIds: Types.ObjectId[]): Promise<number> {
    if (leagueIds.length === 0) return 0;
    return this.hostedTournamentModel
      .countDocuments({
        league: { $in: leagueIds },
        archived: { $ne: true },
        completedAt: null,
      })
      .exec();
  }

  async findAllByLeague(league: LeagueDocument): Promise<HostedTournament[]> {
    const docs = await this.hostedTournamentModel
      .find({ league: league._id })
      .sort({ _id: 1 })
      .exec();
    const [metas, stagesByDoc] = await Promise.all([
      tierListMetas(this.tierListModel, docs),
      this.resolveStagesFor(docs.map((doc) => doc.stages)),
    ]);
    return docs.map((doc, index) =>
      HostedTournamentMapper.fromDatabase(
        doc,
        league,
        stagesByDoc[index],
        metas.get(doc._id.toString()) ?? null,
      ),
    );
  }

  async findByParticipant(sub: string): Promise<HostedTournament[]> {
    const coaches = await this.coachRepo.findByAuth0Id(sub);
    if (coaches.length === 0) return [];

    const teams = await this.teamRepo.findManyByIds(
      coaches.map((coach) => coach.teamId),
    );
    const tournamentIds = [
      ...new Set(teams.map((team) => team.tournamentId.toString())),
    ];
    if (tournamentIds.length === 0) return [];

    const docs = await this.hostedTournamentModel
      .find({ _id: { $in: tournamentIds } })
      .sort({ createdAt: -1 })
      .exec();

    return this.hydrate(docs);
  }

  async findActiveInLeagues(
    leagueIds: Types.ObjectId[],
  ): Promise<HostedTournament[]> {
    if (leagueIds.length === 0) return [];
    const docs = await this.hostedTournamentModel
      .find({
        league: { $in: leagueIds },
        archived: { $ne: true },
        completedAt: null,
      })
      .sort({ createdAt: 1 })
      .exec();

    return this.hydrate(docs);
  }

  async findAdvertisedActive(): Promise<HostedTournament[]> {
    const docs = await this.hostedTournamentModel
      .find({
        advertised: true,
        visibility: { $ne: "private" },
        archived: { $ne: true },
        completedAt: null,
      })
      .sort({ createdAt: 1 })
      .exec();
    return this.hydrate(docs);
  }

  async findManyByIds(
    tournamentIds: (Types.ObjectId | string)[],
  ): Promise<HostedTournament[]> {
    if (tournamentIds.length === 0) return [];
    const docs = await this.hostedTournamentModel
      .find({ _id: { $in: tournamentIds } })
      .sort({ createdAt: -1 })
      .exec();

    return this.hydrate(docs);
  }

  async findUsingTierLists(
    tierListIds: readonly string[],
  ): Promise<HostedTournament[]> {
    if (!tierListIds.length) return [];
    const docs = await this.hostedTournamentModel
      .find({
        tierList: { $in: tierListIds.map((id) => new Types.ObjectId(id)) },
      })
      .sort({ createdAt: -1 })
      .exec();
    if (!docs.length) return [];
    return this.hydrate(docs);
  }

  async isTierListUsed(
    tierListId: string,
    { otherThan, live = false }: { otherThan?: string; live?: boolean } = {},
  ): Promise<boolean> {
    return !!(await this.hostedTournamentModel
      .exists({
        tierList: new Types.ObjectId(tierListId),
        ...(otherThan && { _id: { $ne: new Types.ObjectId(otherThan) } }),
        ...(live && { completedAt: null, archived: { $ne: true } }),
      })
      .exec());
  }

  async findByStaff(sub: string): Promise<HostedTournament[]> {
    const leagues = await this.leagueRepo.findManagedBy(sub);
    if (leagues.length === 0) return [];
    const docs = await this.hostedTournamentModel
      .find({ league: { $in: leagues.map((league) => league._id) } })
      .sort({ createdAt: -1 })
      .exec();

    return this.hydrate(docs);
  }

  private async hydrate(
    docs: HostedTournamentDocument[],
  ): Promise<HostedTournament[]> {
    if (docs.length === 0) return [];
    const leagueIds = [...new Set(docs.map((doc) => doc.league.toString()))];
    const [leagues, metas, stagesByDoc] = await Promise.all([
      this.leagueRepo.findManyByIds(leagueIds),
      tierListMetas(this.tierListModel, docs),
      this.resolveStagesFor(docs.map((doc) => doc.stages)),
    ]);
    const leaguesById = new Map(
      leagues.map((league) => [league._id.toString(), league]),
    );

    return docs.flatMap((doc, index) => {
      const league = leaguesById.get(doc.league.toString());
      if (!league) return [];
      return [
        HostedTournamentMapper.fromDatabase(
          doc,
          league,
          stagesByDoc[index],
          metas.get(doc._id.toString()) ?? null,
        ),
      ];
    });
  }

  private async resolveTierListMeta(
    doc: HostedTournamentDocument,
  ): Promise<TournamentTierListMeta> {
    const metas = await tierListMetas(this.tierListModel, [doc]);
    return metas.get(doc._id.toString()) ?? null;
  }

  private async resolveStages(stageIds: Types.ObjectId[]) {
    const [stages] = await this.resolveStagesFor([stageIds]);
    return stages;
  }

  private async resolveStagesFor(
    stageIdLists: Types.ObjectId[][],
  ): Promise<StageDocument[][]> {
    const ids = [
      ...new Set(stageIdLists.flat().map((id) => id.toString())),
    ];
    if (ids.length === 0) return stageIdLists.map(() => []);
    const stages = await this.stageRepo.findManyByIds(ids);
    const byId = new Map(stages.map((stage) => [stage._id.toString(), stage]));
    return stageIdLists.map((list) =>
      list.flatMap((id) => byId.get(id.toString()) ?? []),
    );
  }

  async updateRules(
    tournamentId: Types.ObjectId | string,
    rules: TournamentRule[],
    rulesShown?: RulesShown,
  ) {
    const result = await this.hostedTournamentModel
      .findOneAndUpdate(
        { _id: { $eq: tournamentId } },
        {
          $set: {
            rules: rules.map(({ title, body, topic }) => ({
              title,
              body,
              ...(topic ? { topic } : {}),
            })),
            ...(rulesShown ? { rulesShown } : {}),
          },
        },
      )
      .exec();
    if (!result)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, { tournamentId });
  }

  async updateSettings(
    tournamentId: Types.ObjectId | string,
    update: Partial<{
      tierList: Types.ObjectId;
      tierListPin: TierListPin;
      draftCount: { min: number; max: number };
      pointTotal: number | null;
      tierRequirements: { tierId: string; required: number; max?: number }[];
      logo: string | null;
      signUpToken: string;
      signUpTokenRotatedAt: Date;
      poolRules: StoredPoolRules;
      draftStart: Date | null;
      draftEnd: Date | null;
    }>,
  ): Promise<void> {
    const setFields: Record<string, unknown> = {};
    const unsetFields: Record<string, ""> = {};
    for (const [key, value] of Object.entries(update)) {
      if (value === null) unsetFields[key] = "";
      else if (value !== undefined) setFields[key] = value;
    }

    const mongoUpdate: Record<string, unknown> = {};
    if (Object.keys(setFields).length) mongoUpdate["$set"] = setFields;
    if (Object.keys(unsetFields).length) mongoUpdate["$unset"] = unsetFields;

    const result = await this.hostedTournamentModel
      .findByIdAndUpdate(tournamentId, mongoUpdate)
      .exec();
    if (!result)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, {
        tournamentId: tournamentId.toString(),
      });
  }

  async transitionPhase(
    tournamentId: Types.ObjectId | string,
    from: TournamentPhase,
    to: TournamentPhase,
    set: Record<string, unknown> = {},
  ): Promise<boolean> {
    const result = await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId, ...phaseIn([from]) },
        { $set: { ...set, phase: to } },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async advancePhase(
    tournamentId: Types.ObjectId | string,
    to: TournamentPhase,
    session?: ClientSession,
  ): Promise<boolean> {
    const result = await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId, ...phaseIn(phasesBefore(to)) },
        { $set: { phase: to } },
        { session },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async setSchedule(
    tournamentId: Types.ObjectId | string,
    schedule: {
      rounds: {
        _id: Types.ObjectId;
        name: string;
        matchDeadline?: Date;
        tradeDeadline?: Date;
      }[];
      stages: Types.ObjectId[];
      currentRoundIndex: number;
      tradesVersion?: number;
    },
  ): Promise<void> {
    const guarded = schedule.tradesVersion !== undefined;
    const result = await this.hostedTournamentModel
      .findOneAndUpdate(
        guarded
          ? this.atTradesVersion(tournamentId, schedule.tradesVersion!)
          : { _id: new Types.ObjectId(tournamentId.toString()) },
        {
          $set: {
            rounds: schedule.rounds,
            stages: schedule.stages,
            currentRoundIndex: schedule.currentRoundIndex,
          },
          ...(guarded ? { $inc: { tradesVersion: 1 } } : {}),
        },
      )
      .exec();
    if (!result)
      throw guarded
        ? new PDZError(ErrorCodes.STAGE.TRADES_CHANGED)
        : new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, {
            tournamentId: tournamentId.toString(),
          });
  }

  async setLiveRound(
    tournamentId: Types.ObjectId | string,
    currentRoundIndex: number,
    liveRoundSet: LiveRoundSet,
  ): Promise<void> {
    await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId },
        { $set: { currentRoundIndex, liveRoundSet } },
      )
      .exec();
  }

  async findRoundPostIds(): Promise<string[]> {
    const docs = await this.hostedTournamentModel
      .find(
        {
          "discordSettings.guildId": { $type: "string" },
          "discordSettings.roundsChannelId": { $type: "string" },
          phase: { $ne: "completed" },
          currentRoundIndex: { $gte: 0 },
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    return docs.map((doc) => doc._id.toString());
  }

  async findAutoRoundIds(): Promise<string[]> {
    const docs = await this.hostedTournamentModel
      .find({ "autoStart.rounds": true, phase: "matches" }, { _id: 1 })
      .lean()
      .exec();
    return docs.map((doc) => doc._id.toString());
  }

  async findAutoDraftIds(
    phases: readonly TournamentPhase[],
  ): Promise<Types.ObjectId[]> {
    const docs = await this.hostedTournamentModel
      .find({ "autoStart.drafts": true, phase: { $in: phases } }, { _id: 1 })
      .lean()
      .exec();
    return docs.map((doc) => doc._id);
  }

  async startRound(
    tournamentId: Types.ObjectId | string,
    { from, roundId }: { from: number; roundId: Types.ObjectId },
  ): Promise<boolean> {
    const result = await this.hostedTournamentModel
      .updateOne(
        {
          _id: tournamentId,
          "autoStart.rounds": true,
          phase: "matches",
          currentRoundIndex: from < 0 ? { $in: [-1, null] } : from,
          [`rounds.${from + 1}._id`]: roundId,
        },
        {
          $set: { currentRoundIndex: from + 1 },
          $unset: { liveRoundSet: "" },
        },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async linkDiscordServer(
    tournamentId: Types.ObjectId | string,
    link: { guildId: string; guildName: string; linkedBy: string },
  ): Promise<string | undefined> {
    const previous = await this.hostedTournamentModel
      .findOneAndUpdate(
        { _id: tournamentId },
        {
          $set: {
            "discordSettings.guildId": link.guildId,
            "discordSettings.guildName": link.guildName,
            "discordSettings.linkedBy": link.linkedBy,
            "discordSettings.linkedAt": new Date(),
          },
        },
      )
      .select("discordSettings.guildId")
      .lean()
      .exec();
    if (!previous)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, {
        tournamentId: tournamentId.toString(),
      });
    return previous.discordSettings?.guildId;
  }

  async clearDiscordTargets(tournamentId: Types.ObjectId | string) {
    await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId },
        {
          $unset: {
            "discordSettings.coachRoleId": "",
            ...DISCORD_CHANNELS_UNSET,
          },
        },
      )
      .exec();
  }

  async unlinkDiscord(tournamentId: Types.ObjectId | string) {
    await this.hostedTournamentModel
      .updateOne(
        { _id: tournamentId },
        {
          $unset: {
            "discordSettings.guildId": "",
            "discordSettings.guildName": "",
            "discordSettings.linkedAt": "",
            "discordSettings.linkedBy": "",
            "discordSettings.coachRoleId": "",
            ...DISCORD_CHANNELS_UNSET,
          },
        },
      )
      .exec();
  }

  async pushTrade(
    tournamentId: Types.ObjectId | string,
    tradesVersion: number,
    trade: object,
  ): Promise<boolean> {
    const result = await this.hostedTournamentModel
      .updateOne(this.atTradesVersion(tournamentId, tradesVersion), {
        $push: { trades: trade },
        $inc: { tradesVersion: 1 },
      })
      .exec();
    return result.modifiedCount === 1;
  }

  async resolvePendingTrade(
    tournamentId: Types.ObjectId | string,
    tradesVersion: number,
    tradeId: Types.ObjectId,
    patch: {
      status: "PENDING" | "APPROVED" | "REJECTED";
      activeRoundId?: Types.ObjectId;
      resolvedBy?: string;
      agreedAt?: Date;
    },
  ): Promise<boolean> {
    const set: Record<string, unknown> = {
      "trades.$.status": patch.status,
    };
    if (patch.activeRoundId !== undefined)
      set["trades.$.activeRoundId"] = patch.activeRoundId;
    if (patch.resolvedBy !== undefined)
      set["trades.$.resolvedBy"] = patch.resolvedBy;
    if (patch.agreedAt !== undefined)
      set["trades.$.agreedAt"] = patch.agreedAt;

    const result = await this.hostedTournamentModel
      .updateOne(
        {
          ...this.atTradesVersion(tournamentId, tradesVersion),
          trades: { $elemMatch: { _id: tradeId, status: "PENDING" } },
        },
        {
          $set: set,
          ...(patch.activeRoundId
            ? { $unset: { "trades.$.activeRound": "" } }
            : {}),
          $inc: { tradesVersion: 1 },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async pullPendingTrade(
    tournamentId: Types.ObjectId | string,
    tradesVersion: number,
    tradeId: Types.ObjectId,
  ): Promise<boolean> {
    const result = await this.hostedTournamentModel
      .updateOne(
        {
          ...this.atTradesVersion(tournamentId, tradesVersion),
          trades: { $elemMatch: { _id: tradeId, status: "PENDING" } },
        },
        {
          $pull: { trades: { _id: tradeId } },
          $inc: { tradesVersion: 1 },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async bumpRosterVersion(tournamentId: Types.ObjectId | string): Promise<void> {
    await this.hostedTournamentModel
      .updateOne(
        { _id: new Types.ObjectId(tournamentId.toString()) },
        { $inc: { rosterVersion: 1 } },
      )
      .exec();
  }

  private atTradesVersion(
    tournamentId: Types.ObjectId | string,
    tradesVersion: number,
  ) {
    return {
      _id: new Types.ObjectId(tournamentId.toString()),
      tradesVersion: tradesVersion === 0 ? { $in: [0, null] } : tradesVersion,
    };
  }
}
