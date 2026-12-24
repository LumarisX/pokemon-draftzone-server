import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes } from "mongoose";
import { Counts } from "./domain/bands";
import { COUNTER_KINDS, CounterKind } from "./telemetry.constants";

export type TelemetryCounterDocument = HydratedDocument<TelemetryCounterEntity>;

@Schema({ collection: "telemetrycounts", versionKey: false })
export class TelemetryCounterEntity {
  @Prop({ type: Date, required: true })
  day!: Date;

  @Prop({ type: String, enum: COUNTER_KINDS, required: true })
  kind!: CounterKind;

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: SchemaTypes.Mixed, default: {} })
  counts!: Counts;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}

export const TelemetryCounterSchema = SchemaFactory.createForClass(
  TelemetryCounterEntity,
);

TelemetryCounterSchema.index({ kind: 1, day: 1, name: 1 }, { unique: true });
TelemetryCounterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
