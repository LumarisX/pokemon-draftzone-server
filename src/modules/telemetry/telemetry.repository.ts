import { Injectable } from "@nestjs/common";
import { InjectConnection, InjectModel } from "@nestjs/mongoose";
import { Connection, Model } from "mongoose";
import { Counts } from "./domain/bands";
import { CounterRow } from "./domain/counter-buffer";
import {
  TelemetryCounterDocument,
  TelemetryCounterEntity,
} from "./telemetry-counter.schema";
import {
  TelemetryProblemDocument,
  TelemetryProblemEntity,
} from "./telemetry-problem.schema";
import {
  CounterKind,
  counterExpiry,
  PROBLEM_LIMIT,
  problemExpiry,
  ProblemSource,
} from "./telemetry.constants";

export interface ProblemSighting {
  key: string;
  source: ProblemSource;
  type: string;
  message: string;
  where: string;
  stack: string[];
  browsers: Counts;
  version: string;
  count: number;
  at: Date;
}

export type SightingOutcome = "new" | "reopened" | "known";

export type StoredProblem = Omit<TelemetryProblemEntity, "expiresAt">;

const PING_TIMEOUT_MS = 3000;

@Injectable()
export class TelemetryRepository {
  constructor(
    @InjectModel(TelemetryCounterEntity.name)
    private readonly counters: Model<TelemetryCounterDocument>,
    @InjectModel(TelemetryProblemEntity.name)
    private readonly problems: Model<TelemetryProblemDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async addCounts(rows: CounterRow[]): Promise<void> {
    if (!rows.length) return;
    await this.counters.bulkWrite(
      rows.map(({ day, kind, name, counts }) => ({
        updateOne: {
          filter: { day, kind, name },
          update: {
            $inc: Object.fromEntries(
              Object.entries(counts).map(([key, n]) => [`counts.${key}`, n]),
            ),
            $setOnInsert: { expiresAt: counterExpiry(kind, day) },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  async countsSince(
    kinds: readonly CounterKind[],
    from: Date,
  ): Promise<CounterRow[]> {
    return this.counters
      .find({ kind: { $in: [...kinds] }, day: { $gte: from } })
      .select("-_id day kind name counts")
      .lean<CounterRow[]>()
      .exec();
  }

  async recordSighting(sighting: ProblemSighting): Promise<SightingOutcome> {
    const { key, count, at, version, browsers, ...rest } = sighting;
    const before = await this.problems
      .findOne({ key: { $eq: key } })
      .select("fixedAt lastVersion")
      .lean()
      .exec();
    const reopened = !!before?.fixedAt && version > before.lastVersion;
    const stillFixed = !!before?.fixedAt && !reopened;

    await this.problems
      .updateOne(
        { key: { $eq: key } },
        {
          $setOnInsert: {
            source: rest.source,
            type: rest.type,
            where: rest.where,
            firstSeen: at,
            firstVersion: version,
          },
          $set: {
            lastSeen: at,
            expiresAt: problemExpiry(at),
            ...(stillFixed
              ? {}
              : {
                  lastVersion: version,
                  message: rest.message,
                  stack: rest.stack,
                }),
          },
          $inc: {
            count,
            ...Object.fromEntries(
              Object.entries(browsers).map(([name, n]) => [
                `browsers.${name}`,
                n,
              ]),
            ),
          },
          ...(reopened ? { $unset: { fixedAt: 1 } } : {}),
        },
        { upsert: true },
      )
      .exec();

    if (!before) await this.trim(rest.source);
    return !before ? "new" : reopened ? "reopened" : "known";
  }

  private async trim(source: ProblemSource): Promise<void> {
    const extra = await this.problems
      .find({ source })
      .sort({ lastSeen: -1 })
      .skip(PROBLEM_LIMIT[source])
      .select("_id")
      .lean()
      .exec();
    if (extra.length)
      await this.problems
        .deleteMany({ _id: { $in: extra.map(({ _id }) => _id) } })
        .exec();
  }

  async listProblems(limit: number): Promise<StoredProblem[]> {
    return this.problems
      .find()
      .sort({ lastSeen: -1 })
      .limit(limit)
      .select("-_id -expiresAt")
      .lean<StoredProblem[]>()
      .exec();
  }

  async setFixed(key: string, fixed: boolean): Promise<boolean> {
    const result = await this.problems
      .updateOne(
        { key: { $eq: key } },
        fixed ? { $set: { fixedAt: new Date() } } : { $unset: { fixedAt: 1 } },
      )
      .exec();
    return result.matchedCount > 0;
  }

  async databaseAnswers(): Promise<boolean> {
    const db = this.connection.db;
    if (this.connection.readyState !== 1 || !db) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        db.command({ ping: 1 }).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), PING_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
