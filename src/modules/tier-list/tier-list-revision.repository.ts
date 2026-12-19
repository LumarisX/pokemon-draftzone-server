import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  RevisionKind,
  TierListRevisionDocument,
  TierListRevisionEntity,
} from "./tier-list-revision.schema";
import { TierListChange, TierListState } from "./tier-list.state";

export type NewRevision = {
  tierListId: string;
  version: number;
  actor: string;
  kind: RevisionKind;
  summary: string;
  changes: TierListChange[];
  state: TierListState;
  restoredFrom?: number;
};

@Injectable()
export class TierListRevisionRepository {
  constructor(
    @InjectModel(TierListRevisionEntity.name)
    private readonly revisionModel: Model<TierListRevisionDocument>,
  ) {}

  async create(revision: NewRevision): Promise<void> {
    await this.revisionModel.create([
      {
        tierList: new Types.ObjectId(revision.tierListId),
        version: revision.version,
        actor: revision.actor,
        kind: revision.kind,
        summary: revision.summary,
        changes: revision.changes,
        state: revision.state,
        restoredFrom: revision.restoredFrom,
      },
    ]);
  }

  async list(
    tierListId: string,
    limit: number,
    before?: number,
  ): Promise<TierListRevisionDocument[]> {
    return this.revisionModel
      .find({
        tierList: new Types.ObjectId(tierListId),
        ...(before !== undefined && { version: { $lt: before } }),
      })
      .select("-state")
      .sort({ version: -1 })
      .limit(limit)
      .exec();
  }

  async find(
    tierListId: string,
    version: number,
  ): Promise<TierListRevisionDocument | null> {
    return this.revisionModel
      .findOne({ tierList: new Types.ObjectId(tierListId), version })
      .exec();
  }

  async stateAt(
    tierListId: string,
    version: number,
  ): Promise<TierListState | null> {
    const revision = await this.revisionModel
      .findOne({ tierList: new Types.ObjectId(tierListId), version })
      .select("state")
      .lean()
      .exec();
    return revision?.state ?? null;
  }

  async formesAt(
    pins: readonly { tierListId: string; version: number }[],
    pokemonIds: readonly string[],
  ): Promise<
    {
      tierList: Types.ObjectId;
      version: number;
      state: {
        ruleset?: string;
        pokemon?: Record<string, { formes?: string[] }>;
      };
    }[]
  > {
    if (!pins.length) return [];
    return this.revisionModel
      .find({
        $or: pins.map((pin) => ({
          tierList: new Types.ObjectId(pin.tierListId),
          version: pin.version,
        })),
      })
      .select([
        "tierList",
        "version",
        "state.ruleset",
        ...pokemonIds.map((id) => `state.pokemon.${id}.formes`),
      ])
      .lean<never>()
      .exec();
  }

  async deleteForTierList(tierListId: string): Promise<void> {
    await this.revisionModel
      .deleteMany({ tierList: new Types.ObjectId(tierListId) })
      .exec();
  }
}
