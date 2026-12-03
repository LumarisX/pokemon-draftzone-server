import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

export const SNAPSHOT_KINDS = ["preseason"] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];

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

@Schema({ _id: false })
export class SnapshotTeamEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  team!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  pool!: Types.ObjectId;

  @Prop({ type: [String], default: [] })
  roster!: string[];

  @Prop({ required: true })
  ballots!: number;

  @Prop({ type: Number, default: null })
  mean!: number | null;

  @Prop({ type: Number, default: null })
  median!: number | null;

  @Prop({ type: [Number], default: [] })
  distribution!: number[];

  @Prop({ type: SchemaTypes.Mixed })
  factors?: Record<string, number>;

  @Prop({ type: Number, default: null })
  rank!: number | null;
}
export const SnapshotTeamSchema = SchemaFactory.createForClass(SnapshotTeamEntity);

export type RankingSnapshotDocument = HydratedDocument<RankingSnapshotEntity>;

@Schema({ collection: "rankingsnapshots" })
export class RankingSnapshotEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  tournament!: Types.ObjectId;

  @Prop({ type: String, enum: SNAPSHOT_KINDS, required: true })
  kind!: SnapshotKind;

  @Prop({ required: true })
  cutoff!: Date;

  @Prop({ required: true })
  takenAt!: Date;

  @Prop({ type: [SnapshotTeamSchema], default: [] })
  teams!: SnapshotTeamEntity[];
}
export const RankingSnapshotSchema = SchemaFactory.createForClass(
  RankingSnapshotEntity,
);
RankingSnapshotSchema.index({ tournament: 1, kind: 1 }, { unique: true });
