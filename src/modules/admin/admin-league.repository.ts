import {
  CoachDocument,
  CoachEntity,
} from "@modules/coach/coach.schema";
import { DraftDocument, DraftEntity } from "@modules/draft/draft.schema";
import { LeagueDocument, LeagueEntity } from "@modules/league/league.schema";
import {
  LeagueMatchupDocument,
  LeagueMatchupEntity,
} from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { StageDocument, StageEntity } from "@modules/stage/stage.schema";
import { TeamDocument, TeamEntity } from "@modules/team/team.schema";
import {
  TierListDocument,
  TierListEntity,
} from "@modules/tier-list/tier-list.schema";
import {
  TournamentApplicationDocument,
  TournamentApplicationEntity,
} from "@modules/tournament-application/tournament-application.schema";
import {
  TournamentLogDocument,
  TournamentLogEntity,
} from "@modules/tournament-log/tournament-log.schema";
import {
  HostedTournamentDocument,
  HostedTournamentEntity,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { HostedTournamentMapper } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.mapper";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, PipelineStage, Types } from "mongoose";
import { LeagueFacts, TournamentFacts } from "./domain/league-overview";
import { BucketCount } from "./domain/time-buckets";

export const LEAGUE_METRICS = [
  "tournaments",
  "signUps",
  "picks",
  "matches",
] as const;

export type LeagueMetric = (typeof LEAGUE_METRICS)[number];

export type DailyCounts = Record<LeagueMetric | "leagues", BucketCount[]>;

type ById<T> = T & { _id: Types.ObjectId };

type TeamTally = ById<{
  approved: number;
  dropped: number;
  lastPickAt: Date | null;
}>;

type PoolTally = ById<{
  pools: number;
  live: number;
  started: number;
  lastChangeAt: Date | null;
}>;

type ApplicationTally = ById<{
  total: number;
  pending: number;
  oldestPendingAt: Date | null;
  lastAt: Date | null;
}>;

type RoundTally = {
  _id: { stage: Types.ObjectId; round?: Types.ObjectId | null };
  total: number;
  played: number;
  open: number;
  lastPlayedAt: Date | null;
};

type MatchTally = {
  total: number;
  played: number;
  late: number;
  lastPlayedAt: Date | null;
};

const WHEN_PLAYED = { $ifNull: ["$playedAt", "$updatedAt"] };

const countWhen = (condition: unknown) => ({
  $sum: { $cond: [condition, 1, 0] },
});

const perDay = (date: unknown): PipelineStage[] => [
  { $project: { at: date } },
  { $match: { at: { $type: "date" } } },
  {
    $group: {
      _id: { $dateTrunc: { date: "$at", unit: "day" } },
      count: { $sum: 1 },
    },
  },
  { $sort: { _id: 1 } },
];

function keyed<T extends { _id: Types.ObjectId }>(rows: T[]): Map<string, T> {
  return new Map(
    rows.filter((row) => row._id).map((row) => [row._id.toString(), row]),
  );
}

@Injectable()
export class AdminLeagueRepository {
  constructor(
    @InjectModel(LeagueEntity.name)
    private readonly leagues: Model<LeagueDocument>,
    @InjectModel(HostedTournamentEntity.name)
    private readonly tournaments: Model<HostedTournamentDocument>,
    @InjectModel(TierListEntity.name)
    private readonly tierLists: Model<TierListDocument>,
    @InjectModel(TeamEntity.name)
    private readonly teams: Model<TeamDocument>,
    @InjectModel(CoachEntity.name)
    private readonly coaches: Model<CoachDocument>,
    @InjectModel(DraftEntity.name)
    private readonly drafts: Model<DraftDocument>,
    @InjectModel(StageEntity.name)
    private readonly stages: Model<StageDocument>,
    @InjectModel(LeagueMatchupEntity.name)
    private readonly matchups: Model<LeagueMatchupDocument>,
    @InjectModel(TournamentApplicationEntity.name)
    private readonly applications: Model<TournamentApplicationDocument>,
    @InjectModel(TournamentLogEntity.name)
    private readonly logs: Model<TournamentLogDocument>,
  ) {}

  async leagueFacts(): Promise<LeagueFacts[]> {
    const docs = await this.leagues
      .find()
      .select("slug name owner organizers createdAt")
      .lean<ById<LeagueEntity & { createdAt?: Date }>[]>()
      .exec();
    return docs.map((doc) => ({
      id: doc._id.toString(),
      slug: doc.slug,
      name: doc.name,
      owner: doc.owner,
      organizers: (doc.organizers ?? []).map(({ sub }) => sub),
      createdAt: doc.createdAt ?? doc._id.getTimestamp(),
    }));
  }

  async tournamentFacts(now: Date): Promise<TournamentFacts[]> {
    const docs = await this.tournaments
      .find()
      .select(
        "slug name league createdAt updatedAt phase completedAt archived visibility advertised tierList maxTeams rounds._id rounds.matchDeadline",
      )
      .lean<ById<HostedTournamentEntity>[]>()
      .exec();
    const deadlines = new Map(
      docs.flatMap((doc) =>
        (doc.rounds ?? []).map((round) => [
          round._id.toString(),
          round.matchDeadline ?? null,
        ]),
      ),
    );
    const [tierLists, teams, pools, applications, matches, logs] =
      await Promise.all([
        this.tierListsOf(docs),
        this.teamTallies(),
        this.poolTallies(),
        this.applicationTallies(),
        this.matchTallies(deadlines, now),
        this.lastLogs(),
      ]);

    return docs.map((doc) => {
      const id = doc._id.toString();
      const tierList = doc.tierList
        ? tierLists.get(doc.tierList.toString())
        : undefined;
      const team = teams.get(id);
      const pool = pools.get(id);
      const application = applications.get(id);
      const match = matches.get(id);
      const completed = !!HostedTournamentMapper.completedAt(doc);
      return {
        slug: doc.slug,
        name: doc.name,
        leagueId: doc.league.toString(),
        createdAt: doc.createdAt ?? doc._id.getTimestamp(),
        phase: completed ? "completed" : (doc.phase ?? "setup"),
        completed,
        visibility: doc.visibility ?? "public",
        advertised: doc.advertised ?? false,
        format: tierList?.format ?? null,
        ruleset: tierList?.ruleset ?? null,
        maxTeams: doc.maxTeams ?? null,
        teams: team?.approved ?? 0,
        droppedTeams: team?.dropped ?? 0,
        applications: application?.total ?? 0,
        pendingApplications: application?.pending ?? 0,
        oldestPendingAt: application?.oldestPendingAt ?? null,
        lastApplicationAt: application?.lastAt ?? null,
        pools: pool?.pools ?? 0,
        livePools: pool?.live ?? 0,
        startedPools: pool?.started ?? 0,
        lastPoolChangeAt: pool?.lastChangeAt ?? null,
        lastPickAt: team?.lastPickAt ?? null,
        matches: match?.total ?? 0,
        playedMatches: match?.played ?? 0,
        lateMatches: match?.late ?? 0,
        lastPlayedAt: match?.lastPlayedAt ?? null,
        lastLogAt: logs.get(id)?.lastAt ?? null,
      };
    });
  }

  async countCoaches(tournamentSlugs: readonly string[]): Promise<number> {
    if (tournamentSlugs.length === 0) return 0;
    const tournamentIds = await this.tournaments
      .distinct("_id", { slug: { $in: tournamentSlugs } })
      .exec();
    const teamIds = await this.teams
      .distinct("_id", {
        tournamentId: { $in: tournamentIds },
        status: "approved",
      })
      .exec();
    const coaches = await this.coaches
      .distinct("auth0Id", { teamId: { $in: teamIds }, leftAt: null })
      .exec();
    return coaches.length;
  }

  async dailyCounts(): Promise<DailyCounts> {
    const [leagues, tournaments, signUps, picks, matches] = await Promise.all([
      this.daily(this.leagues, perDay({ $ifNull: ["$createdAt", { $toDate: "$_id" }] })),
      this.daily(
        this.tournaments,
        perDay({ $ifNull: ["$createdAt", { $toDate: "$_id" }] }),
      ),
      this.daily(this.applications, perDay("$submittedAt")),
      this.daily(this.teams, [
        { $project: { at: "$pickLog.timestamp" } },
        { $unwind: "$at" },
        ...perDay("$at"),
      ]),
      this.daily(this.matchups, [
        { $match: { winner: { $ne: null } } },
        ...perDay(WHEN_PLAYED),
      ]),
    ]);
    return { leagues, tournaments, signUps, picks, matches };
  }

  private async daily(
    model: { aggregate: Model<LeagueDocument>["aggregate"] },
    pipeline: PipelineStage[],
  ): Promise<BucketCount[]> {
    const rows = await model
      .aggregate<{ _id: Date; count: number }>(pipeline)
      .exec();
    return rows.map((row) => ({ date: row._id, count: row.count }));
  }

  private async tierListsOf(docs: readonly HostedTournamentEntity[]) {
    const ids = docs.flatMap((doc) => (doc.tierList ? [doc.tierList] : []));
    const rows = await this.tierLists
      .find({ _id: { $in: ids } })
      .select("format ruleset")
      .lean<ById<{ format?: string; ruleset?: string }>[]>()
      .exec();
    return keyed(rows);
  }

  private async teamTallies() {
    const rows = await this.teams
      .aggregate<TeamTally>([
        {
          $project: {
            tournamentId: 1,
            dropped: { $eq: ["$status", "dropped"] },
            lastPickAt: { $max: "$pickLog.timestamp" },
          },
        },
        {
          $group: {
            _id: "$tournamentId",
            approved: countWhen({ $not: ["$dropped"] }),
            dropped: countWhen("$dropped"),
            lastPickAt: { $max: "$lastPickAt" },
          },
        },
      ])
      .exec();
    return keyed(rows);
  }

  private async poolTallies() {
    const rows = await this.drafts
      .aggregate<PoolTally>([
        {
          $group: {
            _id: "$tournamentId",
            pools: { $sum: 1 },
            live: countWhen({ $in: ["$status", ["IN_PROGRESS", "PAUSED"]] }),
            started: countWhen({
              $in: ["$status", ["IN_PROGRESS", "PAUSED", "COMPLETED"]],
            }),
            lastChangeAt: { $max: "$updatedAt" },
          },
        },
      ])
      .exec();
    return keyed(rows);
  }

  private async applicationTallies() {
    const pending = { $eq: ["$status", "pending"] };
    const rows = await this.applications
      .aggregate<ApplicationTally>([
        {
          $group: {
            _id: "$tournamentId",
            total: { $sum: 1 },
            pending: countWhen(pending),
            oldestPendingAt: {
              $min: { $cond: [pending, "$submittedAt", null] },
            },
            lastAt: { $max: "$submittedAt" },
          },
        },
      ])
      .exec();
    return keyed(rows);
  }

  private async matchTallies(
    deadlines: ReadonlyMap<string, Date | null>,
    now: Date,
  ): Promise<Map<string, MatchTally>> {
    const played = { $ne: [{ $ifNull: ["$winner", null] }, null] };
    const [stages, rows] = await Promise.all([
      this.stages
        .find()
        .select("tournamentId")
        .lean<ById<{ tournamentId: Types.ObjectId }>[]>()
        .exec(),
      this.matchups
        .aggregate<RoundTally>([
          {
            $group: {
              _id: { stage: "$stage", round: "$round" },
              total: { $sum: 1 },
              played: countWhen(played),
              open: countWhen({
                $and: [
                  { $not: [played] },
                  { $ne: [{ $ifNull: ["$side1.team", null] }, null] },
                  { $ne: [{ $ifNull: ["$side2.team", null] }, null] },
                ],
              }),
              lastPlayedAt: { $max: { $cond: [played, WHEN_PLAYED, null] } },
            },
          },
        ])
        .exec(),
    ]);
    const owners = keyed(stages);
    const tallies = new Map<string, MatchTally>();
    for (const row of rows) {
      const stage = row._id.stage && owners.get(row._id.stage.toString());
      if (!stage) continue;
      const id = stage.tournamentId.toString();
      const tally = tallies.get(id) ?? {
        total: 0,
        played: 0,
        late: 0,
        lastPlayedAt: null,
      };
      const deadline = row._id.round
        ? deadlines.get(row._id.round.toString())
        : null;
      tally.total += row.total;
      tally.played += row.played;
      if (deadline && deadline < now) tally.late += row.open;
      if (
        row.lastPlayedAt &&
        (!tally.lastPlayedAt || row.lastPlayedAt > tally.lastPlayedAt)
      )
        tally.lastPlayedAt = row.lastPlayedAt;
      tallies.set(id, tally);
    }
    return tallies;
  }

  private async lastLogs() {
    const rows = await this.logs
      .aggregate<ById<{ lastAt: Date | null }>>([
        { $group: { _id: "$tournament", lastAt: { $max: "$createdAt" } } },
      ])
      .exec();
    return keyed(rows);
  }
}
