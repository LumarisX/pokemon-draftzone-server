import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { generateSlug } from "@core/slug";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  LeagueMatchupDocument,
  LeagueMatchupEntity,
  PokemonResultStatsEntity,
} from "./league-matchup.schema";

const TEAM_POPULATE = [
  {
    path: "side1.team",
    populate: [{ path: "primaryCoach" }, { path: "coaches" }],
  },
  {
    path: "side2.team",
    populate: [{ path: "primaryCoach" }, { path: "coaches" }],
  },
];

const NAMED_TEAM = {
  select: "teamName slug logo primaryCoach",
  populate: [{ path: "primaryCoach", select: "name" }],
};

const ROSTER_TEAM = {
  select:
    "teamName slug logo draftId primaryCoach pickLog.pokemon.id pickLog.addons",
  populate: [
    { path: "primaryCoach", select: "name" },
    { path: "coaches", select: "auth0Id role leftAt teamId" },
  ],
};

const WITHOUT_PRIVATE_TEXT = [
  "-side1.notes",
  "-side1.paste",
  "-side2.notes",
  "-side2.paste",
  "-report.results",
  "-report.side1Paste",
  "-report.side2Paste",
].join(" ");

const ONE_BATCH = 1000;

type StoredStats = Map<string, PokemonResultStatsEntity>;

export type MatchupView = LeagueMatchupEntity & { _id: Types.ObjectId };

const POST_FIELDS =
  "stage round winner advances deadline report.submittedAt side1.team side1.score side2.team side2.score";

export type PostMatchup = Pick<
  LeagueMatchupEntity,
  "stage" | "round" | "winner" | "advances" | "deadline" | "side1" | "side2"
> & { _id: Types.ObjectId; report?: { submittedAt?: Date } };

function bothSides(team: typeof NAMED_TEAM | typeof ROSTER_TEAM) {
  return [
    { path: "side1.team", ...team },
    { path: "side2.team", ...team },
  ];
}

function statsView(stored: unknown): StoredStats {
  const entries = Object.entries(
    (stored ?? {}) as Record<string, PokemonResultStatsEntity>,
  );
  return new Map(
    entries.map(([id, { status, kills }]) => [
      id,
      {
        ...(kills
          ? {
              kills: {
                direct: kills.direct,
                indirect: kills.indirect,
                teammate: kills.teammate,
              },
            }
          : {}),
        status,
      },
    ]),
  );
}

function matchupView(stored: MatchupView): MatchupView {
  return {
    ...stored,
    results: (stored.results ?? []).map((result) => ({
      ...result,
      side1: { ...result.side1, pokemon: statsView(result.side1.pokemon) },
      side2: { ...result.side2, pokemon: statsView(result.side2.pokemon) },
    })),
  };
}

function withSlugs<T extends Partial<LeagueMatchupEntity>>(docs: T[]): T[] {
  return docs.map((doc) => (doc.slug ? doc : { ...doc, slug: generateSlug() }));
}

@Injectable()
export class LeagueMatchupRepository {
  constructor(
    @InjectModel(LeagueMatchupEntity.name)
    private readonly matchupModel: Model<LeagueMatchupDocument>,
  ) {}

  async findByStage(
    stageId: Types.ObjectId | string,
    options?: { teamIds?: (Types.ObjectId | string)[] },
  ) {
    const hasTeamFilter = options?.teamIds && options.teamIds.length > 0;
    return this.matchupModel
      .find({
        stage: stageId,
        ...(hasTeamFilter
          ? {
              $or: [
                { "side1.team": { $in: options!.teamIds } },
                { "side2.team": { $in: options!.teamIds } },
              ],
            }
          : undefined),
      })
      .populate(TEAM_POPULATE)
      .exec();
  }

  async findByRoundsInStage(
    stageId: Types.ObjectId | string,
    roundIds: (Types.ObjectId | string)[],
    options?: { teamIds?: (Types.ObjectId | string)[] },
  ) {
    const hasTeamFilter = options?.teamIds && options.teamIds.length > 0;
    return this.matchupModel
      .find({
        stage: stageId,
        round: { $in: roundIds },
        ...(hasTeamFilter
          ? {
              $or: [
                { "side1.team": { $in: options!.teamIds } },
                { "side2.team": { $in: options!.teamIds } },
              ],
            }
          : undefined),
      })
      .sort({ _id: 1 })
      .populate(TEAM_POPULATE)
      .exec();
  }

  async countByStage(stageId: Types.ObjectId | string): Promise<number> {
    return this.matchupModel.countDocuments({ stage: stageId }).exec();
  }

  async createMany(
    matchups: (Partial<LeagueMatchupEntity> & { _id: Types.ObjectId })[],
  ): Promise<LeagueMatchupDocument[]> {
    const inserted = await this.matchupModel.insertMany(withSlugs(matchups));
    return inserted as unknown as LeagueMatchupDocument[];
  }

  async findStructureByStage(stageId: Types.ObjectId | string) {
    return this.matchupModel
      .find({ stage: stageId })
      .select("round position label side1 side2 results")
      .sort({ _id: 1 })
      .lean();
  }

  async findStructureByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds } })
      .select(
        "stage slug round position label deadline side1 side2 results",
      )
      .sort({ _id: 1 })
      .lean();
  }

  async findLabelFieldsByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds } })
      .select("stage slug round position label")
      .sort({ _id: 1 })
      .batchSize(ONE_BATCH)
      .lean();
  }

  async findUnresolvedByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({
        stage: { $in: stageIds },
        "side1.team": { $ne: null },
        "side2.team": { $ne: null },
        winner: { $eq: null },
      })
      .select("slug round side1.team side2.team")
      .sort({ _id: 1 })
      .populate<{
        side1: { team: { teamName: string } };
        side2: { team: { teamName: string } };
      }>([
        { path: "side1.team", select: "teamName" },
        { path: "side2.team", select: "teamName" },
      ])
      .lean()
      .exec();
  }

  async findByRoundsAcrossStages(
    stageIds: (Types.ObjectId | string)[],
    roundIds: (Types.ObjectId | string)[],
    options?: { teamIds?: (Types.ObjectId | string)[] },
  ): Promise<MatchupView[]> {
    if (stageIds.length === 0 || roundIds.length === 0) return [];
    const hasTeamFilter = options?.teamIds && options.teamIds.length > 0;
    const matchups = await this.matchupModel
      .find({
        stage: { $in: stageIds },
        round: { $in: roundIds },
        ...(hasTeamFilter
          ? {
              $or: [
                { "side1.team": { $in: options!.teamIds } },
                { "side2.team": { $in: options!.teamIds } },
              ],
            }
          : undefined),
      })
      .select(WITHOUT_PRIVATE_TEXT)
      .sort({ _id: 1 })
      .batchSize(ONE_BATCH)
      .populate(bothSides(ROSTER_TEAM))
      .lean<MatchupView[]>()
      .exec();
    return matchups.map(matchupView);
  }

  async findByStages(
    stageIds: (Types.ObjectId | string)[],
    options?: { teamIds?: (Types.ObjectId | string)[] },
  ): Promise<MatchupView[]> {
    if (stageIds.length === 0) return [];
    const hasTeamFilter = options?.teamIds && options.teamIds.length > 0;
    const matchups = await this.matchupModel
      .find({
        stage: { $in: stageIds },
        ...(hasTeamFilter
          ? {
              $or: [
                { "side1.team": { $in: options!.teamIds } },
                { "side2.team": { $in: options!.teamIds } },
              ],
            }
          : undefined),
      })
      .select(WITHOUT_PRIVATE_TEXT)
      .sort({ _id: 1 })
      .batchSize(ONE_BATCH)
      .populate(bothSides(NAMED_TEAM))
      .lean<MatchupView[]>()
      .exec();
    return matchups.map(matchupView);
  }

  async findScoringByStages(
    stageIds: (Types.ObjectId | string)[],
    teamIds: (Types.ObjectId | string)[],
  ) {
    if (stageIds.length === 0 || teamIds.length === 0) return [];
    return this.matchupModel
      .find({
        stage: { $in: stageIds },
        $or: [
          { "side1.team": { $in: teamIds } },
          { "side2.team": { $in: teamIds } },
        ],
      })
      .select(
        "slug stage round winner forfeit advances scheduledDate deadline side1.team side1.score side2.team side2.score results report.submittedAt report.team report.dispute",
      )
      .sort({ _id: 1 })
      .exec();
  }

  async findHeldReportsByStages(stageIds: Types.ObjectId[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({
        stage: { $in: stageIds },
        "report.submittedAt": { $exists: true },
        winner: { $eq: null },
      })
      .select("stage round deadline report.submittedAt report.dispute")
      .lean();
  }

  async findForRoundPost(
    stageIds: Types.ObjectId[],
    roundId: Types.ObjectId,
  ): Promise<PostMatchup[]> {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds }, round: roundId })
      .select(POST_FIELDS)
      .sort({ _id: 1 })
      .lean<PostMatchup[]>()
      .exec();
  }

  async findOpenDueBetween(due: {
    stageIds: Types.ObjectId[];
    roundIds: Types.ObjectId[];
    dueRoundIds: Types.ObjectId[];
    from: Date;
    to: Date;
  }): Promise<PostMatchup[]> {
    if (!due.stageIds.length || !due.roundIds.length) return [];
    return this.matchupModel
      .find({
        stage: { $in: due.stageIds },
        round: { $in: due.roundIds },
        winner: { $eq: null },
        advances: { $eq: null },
        "report.submittedAt": { $eq: null },
        "side1.team": { $ne: null },
        "side2.team": { $ne: null },
        $or: [
          { deadline: { $gt: due.from, $lte: due.to } },
          { deadline: { $eq: null }, round: { $in: due.dueRoundIds } },
        ],
      })
      .select(POST_FIELDS)
      .sort({ _id: 1 })
      .lean<PostMatchup[]>()
      .exec();
  }

  async claimReminder(
    matchupId: Types.ObjectId,
    deadline: Date,
  ): Promise<boolean> {
    const result = await this.matchupModel
      .updateOne(
        { _id: matchupId, remindedFor: { $ne: deadline } },
        { $set: { remindedFor: deadline } },
        { timestamps: false },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async hasPlayedInRounds(
    stageIds: Types.ObjectId[],
    roundIds: Types.ObjectId[],
    teamIds: Types.ObjectId[],
  ): Promise<boolean> {
    if (!stageIds.length || !roundIds.length || !teamIds.length) return false;
    const found = await this.matchupModel
      .exists({
        stage: { $in: stageIds },
        round: { $in: roundIds },
        $and: [
          {
            $or: [
              { "side1.team": { $in: teamIds } },
              { "side2.team": { $in: teamIds } },
            ],
          },
          {
            $or: [
              { winner: { $ne: null } },
              { "report.submittedAt": { $exists: true } },
            ],
          },
        ],
      })
      .exec();
    return !!found;
  }

  async progressByStages(
    stageIds: Types.ObjectId[],
  ): Promise<{ stageId: string; total: number; played: number; held: number }[]> {
    if (stageIds.length === 0) return [];
    const rows = await this.matchupModel
      .aggregate<{
        _id: Types.ObjectId;
        total: number;
        played: number;
        held: number;
      }>([
        { $match: { stage: { $in: stageIds } } },
        {
          $project: {
            stage: 1,
            played: { $cond: [{ $ifNull: ["$winner", false] }, 1, 0] },
            held: {
              $cond: [
                {
                  $and: [
                    { $ifNull: ["$report.submittedAt", false] },
                    { $not: [{ $ifNull: ["$winner", false] }] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
        {
          $group: {
            _id: "$stage",
            total: { $sum: 1 },
            played: { $sum: "$played" },
            held: { $sum: "$held" },
          },
        },
      ])
      .exec();
    return rows.map((row) => ({
      stageId: row._id.toString(),
      total: row.total,
      played: row.played,
      held: row.held,
    }));
  }

  async fingerprintsByStages(
    stageIds: Types.ObjectId[],
  ): Promise<{ stageId: string; count: number; latest: Date | null }[]> {
    if (stageIds.length === 0) return [];
    const rows = await this.matchupModel
      .aggregate<{ _id: Types.ObjectId; count: number; latest: Date | null }>([
        { $match: { stage: { $in: stageIds } } },
        {
          $group: {
            _id: "$stage",
            count: { $sum: 1 },
            latest: { $max: "$updatedAt" },
          },
        },
      ])
      .exec();
    return rows.map((row) => ({
      stageId: row._id.toString(),
      count: row.count,
      latest: row.latest ?? null,
    }));
  }

  async firstResultAt(
    stageIds: (Types.ObjectId | string)[],
  ): Promise<Date | null> {
    if (stageIds.length === 0) return null;
    const docs = await this.matchupModel
      .find({
        stage: { $in: stageIds },
        $or: [
          { winner: { $exists: true, $ne: null } },
          { "report.submittedAt": { $exists: true } },
        ],
      })
      .select("updatedAt report.submittedAt")
      .lean()
      .exec();
    const times = docs
      .map((doc) => {
        const decided = doc as {
          updatedAt?: Date;
          report?: { submittedAt?: Date | null } | null;
        };
        return (decided.report?.submittedAt ?? decided.updatedAt)?.getTime();
      })
      .filter((time): time is number => time !== undefined);
    return times.length ? new Date(Math.min(...times)) : null;
  }

  async findSeasonByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds } })
      .select(
        "slug stage round winner forfeit advances scheduledDate deadline side1.team side1.score side2.team side2.score results.winner results.side1.score results.side2.score",
      )
      .sort({ _id: 1 })
      .exec();
  }

  async applyStructureDiff(options: {
    creates: (Partial<LeagueMatchupEntity> & { _id: Types.ObjectId })[];
    updates: { _id: Types.ObjectId; set: Record<string, unknown> }[];
    deletes: Types.ObjectId[];
  }): Promise<void> {
    const ops = [
      ...withSlugs(options.creates).map((doc) => ({
        insertOne: { document: doc },
      })),
      ...options.updates.map(({ _id, set }) => ({
        updateOne: { filter: { _id }, update: { $set: set } },
      })),
      ...(options.deletes.length
        ? [{ deleteMany: { filter: { _id: { $in: options.deletes } } } }]
        : []),
    ];
    if (ops.length === 0) return;
    await this.matchupModel.bulkWrite(ops as never);
  }

  async deleteByStage(stageId: Types.ObjectId | string): Promise<number> {
    const result = await this.matchupModel
      .deleteMany({ stage: stageId })
      .exec();
    return result.deletedCount;
  }

  async hasResultInTournament(
    tournamentId: Types.ObjectId | string,
  ): Promise<boolean> {
    const found = await this.matchupModel
      .exists({ tournamentId, winner: { $exists: true, $ne: null } })
      .exec();
    return !!found;
  }

  async findByIdInTournament(
    tournamentId: Types.ObjectId | string,
    matchupId: Types.ObjectId | string,
  ) {
    return this.matchupModel
      .findOne({ _id: matchupId, tournamentId })
      .exec();
  }

  async findBySlug(tournamentId: Types.ObjectId | string, slug: string) {
    const matchup = await this.matchupModel
      .findOne({ slug: { $eq: slug }, tournamentId })
      .exec();
    if (!matchup)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_FOUND, { matchupSlug: slug });
    return matchup;
  }

  async findBySlugPopulated(
    tournamentId: Types.ObjectId | string,
    slug: string,
  ) {
    const matchup = await this.matchupModel
      .findOne({ slug: { $eq: slug }, tournamentId })
      .populate(TEAM_POPULATE)
      .exec();
    if (!matchup)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_FOUND, { matchupSlug: slug });
    return matchup;
  }

  async findAdvancementFieldsByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds } })
      .select("winner advances side1.slot side1.team side2.slot side2.team")
      .sort({ _id: 1 })
      .batchSize(ONE_BATCH)
      .lean();
  }

  async findRoundFieldsByStages(stageIds: (Types.ObjectId | string)[]) {
    if (stageIds.length === 0) return [];
    return this.matchupModel
      .find({ stage: { $in: stageIds } })
      .select(
        "stage round status winner advances side1.slot side1.team side2.slot side2.team",
      )
      .sort({ _id: 1 })
      .batchSize(ONE_BATCH)
      .lean();
  }

  async applyAdvancementDiff(
    changes: {
      _id: Types.ObjectId | string;
      side: "side1" | "side2";
      team: Types.ObjectId | null;
    }[],
  ): Promise<void> {
    if (changes.length === 0) return;
    await this.matchupModel.bulkWrite(
      changes.map(({ _id, side, team }) => ({
        updateOne: {
          filter: { _id },
          update: team
            ? { $set: { [`${side}.team`]: team } }
            : { $unset: { [`${side}.team`]: "" } },
        },
      })) as never,
    );
  }

}
