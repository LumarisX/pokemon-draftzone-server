import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes } from "mongoose";
import { Counts } from "./domain/bands";
import { PROBLEM_SOURCES, ProblemSource } from "./telemetry.constants";

export type TelemetryProblemDocument = HydratedDocument<TelemetryProblemEntity>;

@Schema({ collection: "telemetryproblems", versionKey: false })
export class TelemetryProblemEntity {
  @Prop({ type: String, required: true, unique: true })
  key!: string;

  @Prop({ type: String, enum: PROBLEM_SOURCES, required: true })
  source!: ProblemSource;

  @Prop({ type: String, required: true })
  type!: string;

  @Prop({ type: String, required: true })
  message!: string;

  @Prop({ type: String, required: true })
  where!: string;

  @Prop({ type: [String], default: [] })
  stack!: string[];

  @Prop({ type: SchemaTypes.Mixed, default: {} })
  browsers!: Counts;

  @Prop({ type: Number, required: true })
  count!: number;

  @Prop({ type: String, required: true })
  firstVersion!: string;

  @Prop({ type: String, required: true })
  lastVersion!: string;

  @Prop({ type: Date, required: true })
  firstSeen!: Date;

  @Prop({ type: Date, required: true })
  lastSeen!: Date;

  @Prop({ type: Date })
  fixedAt?: Date;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}

export const TelemetryProblemSchema = SchemaFactory.createForClass(
  TelemetryProblemEntity,
);

TelemetryProblemSchema.index({ source: 1, lastSeen: -1 });
TelemetryProblemSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
