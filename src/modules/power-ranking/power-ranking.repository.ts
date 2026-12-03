import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import mongoose, { Model, Types } from "mongoose";
import { BallotGrade, GradeEvent, TeamCrowd } from "./power-ranking.domain";
import {
  RankingBallotDocument,
  RankingBallotEntity,
  RankingGradeEventDocument,
  RankingGradeEventEntity,
  RankingSnapshotDocument,
  RankingSnapshotEntity,
  SnapshotKind,
} from "./power-ranking.schema";

export type StoredBallot = {
  account: string;
  grades: BallotGrade[];
  updatedAt: Date | null;
};

export type NewGradeEvent = GradeEvent & { roster: string[] };

export type SnapshotTeam = TeamCrowd & { pool: string; roster: string[] };

export type StoredSnapshot = {
  kind: SnapshotKind;
  cutoff: Date;
  takenAt: Date;
  teams: SnapshotTeam[];
};

function toBallot(doc: RankingBallotDocument): StoredBallot {
  return {
    account: doc.account,
    updatedAt: doc.updatedAt ?? null,
    grades: doc.grades.map((grade) => ({
      team: grade.team.toString(),
      pool: grade.pool.toString(),
      grade: grade.grade ?? null,
      order: grade.order,
      factors: grade.factors,
      note: grade.note,
    })),
  };
}

@Injectable()
export class PowerRankingRepository {
  constructor(
    @InjectModel(RankingBallotEntity.name)
    private readonly ballotModel: Model<RankingBallotDocument>,
    @InjectModel(RankingGradeEventEntity.name)
    private readonly eventModel: Model<RankingGradeEventDocument>,
    @InjectModel(RankingSnapshotEntity.name)
    private readonly snapshotModel: Model<RankingSnapshotDocument>,
  ) {}

  async findBallot(
    tournamentId: string,
    account: string,
  ): Promise<StoredBallot | null> {
    const doc = await this.ballotModel
      .findOne({ tournament: new Types.ObjectId(tournamentId), account })
      .exec();
    return doc ? toBallot(doc) : null;
  }

  async findBallots(tournamentId: string): Promise<StoredBallot[]> {
    const docs = await this.ballotModel
      .find({ tournament: new Types.ObjectId(tournamentId) })
      .exec();
    return docs.map(toBallot);
  }

  async findBallotsByAccount(
    account: string,
  ): Promise<(StoredBallot & { tournament: string })[]> {
    const docs = await this.ballotModel
      .find({ account })
      .sort({ updatedAt: -1 })
      .exec();
    return docs.map((doc) => ({
      ...toBallot(doc),
      tournament: doc.tournament.toString(),
    }));
  }

  async saveBallot(
    tournamentId: string,
    account: string,
    grades: BallotGrade[],
  ): Promise<void> {
    await this.ballotModel
      .updateOne(
        { tournament: new Types.ObjectId(tournamentId), account },
        {
          $set: {
            grades: grades.map((grade) => ({
              team: new Types.ObjectId(grade.team),
              pool: new Types.ObjectId(grade.pool),
              grade: grade.grade,
              order: grade.order,
              factors: grade.factors,
              note: grade.note,
            })),
          },
        },
        { upsert: true },
      )
      .exec();
  }

  async deleteBallot(tournamentId: string, account: string): Promise<void> {
    await this.ballotModel
      .deleteOne({ tournament: new Types.ObjectId(tournamentId), account })
      .exec();
  }

  async appendEvents(
    tournamentId: string,
    events: NewGradeEvent[],
  ): Promise<void> {
    if (events.length === 0) return;
    const tournament = new Types.ObjectId(tournamentId);
    await this.eventModel.insertMany(
      events.map((event) => ({
        tournament,
        account: event.account,
        team: new Types.ObjectId(event.team),
        pool: new Types.ObjectId(event.pool),
        grade: event.grade,
        factors: event.factors,
        own: event.own,
        roster: event.roster,
        at: event.at,
      })),
    );
  }

  async findEventsUntil(
    tournamentId: string,
    until: Date,
  ): Promise<GradeEvent[]> {
    const docs = await this.eventModel
      .find({
        tournament: new Types.ObjectId(tournamentId),
        at: { $lte: until },
      })
      .sort({ at: 1, _id: 1 })
      .lean()
      .exec();
    return docs.map((doc) => ({
      account: doc.account,
      team: doc.team.toString(),
      pool: doc.pool.toString(),
      grade: doc.grade ?? null,
      factors: doc.factors,
      own: doc.own,
      at: doc.at,
    }));
  }

  async findEventsByAccount(
    account: string,
  ): Promise<(GradeEvent & { tournament: string })[]> {
    const docs = await this.eventModel
      .find({ account })
      .sort({ at: 1, _id: 1 })
      .lean()
      .exec();
    return docs.map((doc) => ({
      tournament: doc.tournament.toString(),
      account: doc.account,
      team: doc.team.toString(),
      pool: doc.pool.toString(),
      grade: doc.grade ?? null,
      factors: doc.factors,
      own: doc.own,
      at: doc.at,
    }));
  }

  async findSnapshot(
    tournamentId: string,
    kind: SnapshotKind,
  ): Promise<StoredSnapshot | null> {
    const doc = await this.snapshotModel
      .findOne({ tournament: new Types.ObjectId(tournamentId), kind })
      .lean()
      .exec();
    if (!doc) return null;
    return {
      kind: doc.kind,
      cutoff: doc.cutoff,
      takenAt: doc.takenAt,
      teams: doc.teams.map((team) => ({
        team: team.team.toString(),
        pool: team.pool.toString(),
        roster: team.roster,
        ballots: team.ballots,
        mean: team.mean ?? null,
        median: team.median ?? null,
        distribution: team.distribution,
        factors: team.factors ?? {},
        rank: team.rank ?? null,
      })),
    };
  }

  async insertSnapshot(
    tournamentId: string,
    snapshot: StoredSnapshot,
  ): Promise<boolean> {
    try {
      await this.snapshotModel.create({
        tournament: new Types.ObjectId(tournamentId),
        kind: snapshot.kind,
        cutoff: snapshot.cutoff,
        takenAt: snapshot.takenAt,
        teams: snapshot.teams.map((team) => ({
          ...team,
          team: new Types.ObjectId(team.team),
          pool: new Types.ObjectId(team.pool),
        })),
      });
      return true;
    } catch (error) {
      if (
        error instanceof mongoose.mongo.MongoServerError &&
        error.code === 11000
      )
        return false;
      throw error;
    }
  }
}
