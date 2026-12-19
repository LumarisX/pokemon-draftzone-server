import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

export type TierListSaveDocument = HydratedDocument<TierListSaveEntity>;

@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: "tierlistsaves",
})
export class TierListSaveEntity {
  @Prop({ required: true })
  account!: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: "TierListEntity", required: true })
  tierList!: Types.ObjectId;
}

export const TierListSaveSchema =
  SchemaFactory.createForClass(TierListSaveEntity);

TierListSaveSchema.index({ account: 1, tierList: 1 });
TierListSaveSchema.index({ tierList: 1 });
