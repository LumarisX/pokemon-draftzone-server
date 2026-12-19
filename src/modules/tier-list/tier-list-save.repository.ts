import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { TierListSaveDocument, TierListSaveEntity } from "./tier-list-save.schema";

export const MAX_SAVED_TIER_LISTS = 200;

@Injectable()
export class TierListSaveRepository {
  constructor(
    @InjectModel(TierListSaveEntity.name)
    private readonly saveModel: Model<TierListSaveDocument>,
  ) {}

  async savedBy(account: string | undefined): Promise<Set<string>> {
    if (!account) return new Set();
    const docs = await this.saveModel
      .find({ account: { $eq: account } })
      .select("tierList")
      .lean()
      .exec();
    return new Set(docs.map((doc) => doc.tierList.toString()));
  }

  async save(account: string, tierListId: string): Promise<void> {
    const entry = { account, tierList: new Types.ObjectId(tierListId) };
    await this.saveModel
      .updateOne(entry, { $setOnInsert: entry }, { upsert: true })
      .exec();
  }

  async unsave(account: string, tierListId: string): Promise<void> {
    await this.saveModel
      .deleteMany({
        account: { $eq: account },
        tierList: new Types.ObjectId(tierListId),
      })
      .exec();
  }

  async deleteForTierList(tierListId: string): Promise<void> {
    await this.saveModel
      .deleteMany({ tierList: new Types.ObjectId(tierListId) })
      .exec();
  }
}
