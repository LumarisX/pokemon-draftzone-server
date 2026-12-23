import { generateSlug } from "@core/slug";
import { HostedTournamentEntity } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";
import { PICKS_VISIBLE_TO, PicksVisibleTo } from "./domain/pick-visibility";
import { ORDER_PROGRESSIONS, OrderProgression } from "./domain/progression";

export type DraftDocument = HydratedDocument<DraftEntity>;

export const ORDER_DRAW_TRIGGERS = [
  "organizer",
  "scheduled",
  "start",
  "legacy",
] as const;
export type OrderDrawTrigger = (typeof ORDER_DRAW_TRIGGERS)[number];

@Schema({ _id: false })
export class TurnPauseEntity {
  @Prop({ required: true })
  start!: Date;

  @Prop({ required: true })
  end!: Date;
}
export const TurnPauseSchema = SchemaFactory.createForClass(TurnPauseEntity);

@Schema({
  timestamps: true,
  collection: "leaguedrafts",
})
export class DraftEntity {
  @Prop({ required: true, default: generateSlug })
  slug!: string;

  @Prop({ required: true })
  name!: string;

  @Prop({
    type: SchemaTypes.ObjectId,
    ref: HostedTournamentEntity.name,
    required: true,
    index: true,
  })
  tournamentId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: ["PRE_DRAFT", "IN_PROGRESS", "PAUSED", "COMPLETED"],
    default: "PRE_DRAFT",
  })
  status!: "PRE_DRAFT" | "IN_PROGRESS" | "PAUSED" | "COMPLETED";

  @Prop({ type: Date, default: null })
  playingAt?: Date | null;

  @Prop({ default: true })
  sequentialTurns!: boolean;

  @Prop({
    type: String,
    enum: ORDER_PROGRESSIONS,
    default: "snake",
  })
  orderProgression!: OrderProgression;

  @Prop()
  remainingTime?: number;

  @Prop({ default: 0 })
  counter!: number;

  @Prop({ default: 0 })
  pickVersion!: number;

  @Prop()
  snipeCount?: number;

  @Prop({ default: 30 })
  skipTimerPenalty!: number;

  @Prop()
  skipTime?: Date;

  @Prop()
  timeUpFor?: Date;

  @Prop()
  turnLength?: number;

  @Prop({ type: [TurnPauseSchema], default: [] })
  turnPauses!: TurnPauseEntity[];

  @Prop()
  channelId?: string;

  @Prop()
  timerLength?: number;

  @Prop({ default: false })
  noTimer!: boolean;

  @Prop({ default: true })
  useRandomSeeding?: boolean;

  @Prop({ type: [SchemaTypes.ObjectId], default: [] })
  teamOrder!: Types.ObjectId[];

  @Prop({ type: Date, default: null })
  orderDrawnAt?: Date | null;

  @Prop({ type: String, enum: ORDER_DRAW_TRIGGERS })
  orderDrawTrigger?: OrderDrawTrigger;

  @Prop({ type: Date, default: null })
  orderRevealAt?: Date | null;

  @Prop({ type: String, enum: PICKS_VISIBLE_TO, default: "everyone" })
  picksVisibleTo!: PicksVisibleTo;

  @Prop({ default: false })
  allowDuplicates!: boolean;

  @Prop({ default: false })
  allowRemovals!: boolean;

  @Prop()
  draftStart?: Date;

  @Prop()
  draftEnd?: Date;
}

export const DraftSchema = SchemaFactory.createForClass(DraftEntity);

DraftSchema.index({ tournamentId: 1, slug: 1 }, { unique: true });
