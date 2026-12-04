import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

@Schema({ _id: false })
export class BallotGradeEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  team!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  pool!: Types.ObjectId;

  @Prop({ type: Number, min: 0, default: null })
  grade!: number | null;

  @Prop({ required: true, default: 0 })
  order!: number;

  @Prop({ type: SchemaTypes.Mixed })
  factors?: Record<string, number>;

  @Prop()
  note?: string;
}
export const BallotGradeSchema = SchemaFactory.createForClass(BallotGradeEntity);

export type RankingBallotDocument = HydratedDocument<RankingBallotEntity>;

@Schema({ timestamps: true, collection: "rankingballots" })
export class RankingBallotEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  tournament!: Types.ObjectId;

  @Prop({ required: true })
  account!: string;

  @Prop({ type: [BallotGradeSchema], default: [] })
  grades!: BallotGradeEntity[];

  createdAt?: Date;
  updatedAt?: Date;
}
export const RankingBallotSchema =
  SchemaFactory.createForClass(RankingBallotEntity);
RankingBallotSchema.index({ tournament: 1, account: 1 }, { unique: true });
RankingBallotSchema.index({ account: 1 });

export type RankingGradeEventDocument =
  HydratedDocument<RankingGradeEventEntity>;

@Schema({ collection: "rankinggradeevents" })
export class RankingGradeEventEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  tournament!: Types.ObjectId;

  @Prop({ required: true })
  account!: string;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  team!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  pool!: Types.ObjectId;

  @Prop({ type: Number, default: null })
  grade!: number | null;

  @Prop({ type: SchemaTypes.Mixed })
  factors?: Record<string, number>;

  @Prop({ required: true, default: false })
  own!: boolean;

  @Prop({ type: [String], default: [] })
  roster!: string[];

  @Prop({ required: true })
  at!: Date;
}
export const RankingGradeEventSchema = SchemaFactory.createForClass(
  RankingGradeEventEntity,
);
RankingGradeEventSchema.index({ tournament: 1, at: 1 });
RankingGradeEventSchema.index({ account: 1 });
