import { generateSlug } from "@core/slug";
import { HostedTournamentEntity } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";
import { PICKS_VISIBLE_TO, PicksVisibleTo } from "./domain/pick-visibility";

@Schema({ _id: false })
export class DraftEventLogEntity {
  @Prop({
    type: String,
    enum: ["PICK", "SKIP", "TIMER_START", "TIMER_PAUSE", "REOPEN", "FINISH"],
    required: true,
  })
  eventType!:
    | "PICK"
    | "SKIP"
    | "TIMER_START"
    | "TIMER_PAUSE"
    | "REOPEN"
    | "FINISH";

  @Prop()
  details?: string;

  @Prop({ default: () => new Date() })
  timestamp!: Date;
}
export const DraftEventLogSchema = SchemaFactory.createForClass(
  DraftEventLogEntity,
);

export type DraftDocument = HydratedDocument<DraftEntity>;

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

  @Prop({ default: true })
  sequentialTurns!: boolean;

  @Prop({ type: String, enum: ["snake", "linear"], default: "snake" })
  orderProgression!: "snake" | "linear";

  @Prop()
  remainingTime?: number;

  @Prop({ default: 0 })
  counter!: number;

  @Prop({ default: 0 })
  pickVersion!: number;

  @Prop()
  snipeCount?: number;

  @Prop({ type: [DraftEventLogSchema], default: [] })
  eventLog!: DraftEventLogEntity[];

  @Prop({ default: 30 })
  skipTimerPenalty!: number;

  @Prop()
  skipTime?: Date;

  @Prop()
  turnLength?: number;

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
