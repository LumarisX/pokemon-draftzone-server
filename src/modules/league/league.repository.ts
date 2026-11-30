import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { LeagueDocument, LeagueEntity } from "./league.schema";

@Injectable()
export class LeagueRepository {
  constructor(
    @InjectModel(LeagueEntity.name)
    private readonly leagueModel: Model<LeagueDocument>,
  ) {}

  async findBySlug(leagueSlug: string): Promise<LeagueDocument> {
    const league = await this.leagueModel.findOne({ slug: leagueSlug }).exec();
    if (!league) throw new PDZError(ErrorCodes.LEAGUE.NOT_FOUND, { leagueSlug });
    return league;
  }

  async findManyByIds(
    leagueIds: (Types.ObjectId | string)[],
  ): Promise<LeagueDocument[]> {
    if (leagueIds.length === 0) return [];
    return this.leagueModel.find({ _id: { $in: leagueIds } }).exec();
  }

  async create(league: {
    name: string;
    description?: string;
    owner: string;
    ownerName?: string;
  }): Promise<LeagueDocument> {
    return this.leagueModel.create(league);
  }

  async update(
    leagueId: Types.ObjectId,
    changes: {
      name?: string;
      description?: string | null;
      logo?: string | null;
      listed?: boolean;
    },
  ): Promise<void> {
    const set: Record<string, string | boolean> = {};
    const unset: Record<string, ""> = {};
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) continue;
      if (value === null) unset[key] = "";
      else set[key] = value;
    }
    await this.leagueModel
      .updateOne(
        { _id: leagueId },
        {
          ...(Object.keys(set).length ? { $set: set } : {}),
          ...(Object.keys(unset).length ? { $unset: unset } : {}),
        },
      )
      .exec();
  }

  async findByOwner(owner: string): Promise<LeagueDocument[]> {
    return this.leagueModel
      .find({ owner: { $eq: owner } })
      .sort({ createdAt: -1 })
      .exec();
  }

  async findListed(): Promise<LeagueDocument[]> {
    return this.leagueModel.find({ listed: true }).sort({ name: 1 }).exec();
  }

  async findManagedBy(sub: string): Promise<LeagueDocument[]> {
    return this.leagueModel
      .find({
        $or: [{ owner: { $eq: sub } }, { "organizers.sub": { $eq: sub } }],
      })
      .sort({ createdAt: -1 })
      .exec();
  }

  async addOrganizer(
    leagueId: Types.ObjectId,
    organizer: { sub: string; name: string },
  ): Promise<boolean> {
    const result = await this.leagueModel
      .updateOne(
        {
          _id: leagueId,
          owner: { $ne: organizer.sub },
          "organizers.sub": { $ne: organizer.sub },
        },
        { $push: { organizers: organizer } },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async removeOrganizer(leagueId: Types.ObjectId, sub: string): Promise<void> {
    await this.leagueModel
      .updateOne({ _id: leagueId }, { $pull: { organizers: { sub } } })
      .exec();
  }

  async setOrganizerName(
    leagueId: Types.ObjectId,
    sub: string,
    name: string,
  ): Promise<void> {
    await this.leagueModel
      .updateOne(
        { _id: leagueId, "organizers.sub": { $eq: sub } },
        { $set: { "organizers.$.name": name } },
      )
      .exec();
  }

  async setOwnerName(leagueId: Types.ObjectId, name: string): Promise<void> {
    await this.leagueModel
      .updateOne({ _id: leagueId }, { $set: { ownerName: name } })
      .exec();
  }

  async renameOrganizerEverywhere(
    sub: string,
    previous: string,
    next: string,
  ): Promise<number> {
    const [organizers, owners] = await Promise.all([
      this.leagueModel
        .updateMany(
          {
            organizers: {
              $elemMatch: { sub: { $eq: sub }, name: { $eq: previous } },
            },
          },
          { $set: { "organizers.$[organizer].name": next } },
          {
            arrayFilters: [
              {
                "organizer.sub": { $eq: sub },
                "organizer.name": { $eq: previous },
              },
            ],
            timestamps: false,
          },
        )
        .exec(),
      this.leagueModel
        .updateMany(
          { owner: { $eq: sub }, ownerName: { $eq: previous } },
          { $set: { ownerName: next } },
          { timestamps: false },
        )
        .exec(),
    ]);
    return organizers.modifiedCount + owners.modifiedCount;
  }

  async findById(leagueId: Types.ObjectId | string): Promise<LeagueDocument> {
    const league = await this.leagueModel.findById(leagueId).exec();
    if (!league)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_FOUND, {
        leagueId: leagueId.toString(),
      });
    return league;
  }
}
