import { generateSlug } from "@core/slug";
import { KO_NOTE_MAX_LENGTH } from "@modules/matchup/domain/kos";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

export const MATCH_SIDES = ["side1", "side2"] as const;
export type LeagueMatchupSide = (typeof MATCH_SIDES)[number];
const MATCH_WINNERS = [...MATCH_SIDES, "draw"] as const;
const MATCH_STATUSES = ["pending", "approved"] as const;
const MATCH_ADVANCEMENTS = ["side1", "side2", "none"] as const;
export const POKEMON_STATUSES = ["brought", "survived", "fainted"] as const;

export type LeagueMatchupWinner = (typeof MATCH_WINNERS)[number];
export type LeagueMatchupStatus = (typeof MATCH_STATUSES)[number];
export type LeagueMatchupAdvancement = (typeof MATCH_ADVANCEMENTS)[number];
export type PokemonResultStatus = (typeof POKEMON_STATUSES)[number];

@Schema({ _id: false })
export class PokemonKillsEntity {
  @Prop()
  direct?: number;

  @Prop()
  indirect?: number;

  @Prop()
  teammate?: number;
}
export const PokemonKillsSchema = SchemaFactory.createForClass(
  PokemonKillsEntity,
);

@Schema({ _id: false })
export class PokemonResultStatsEntity {
  @Prop({ type: PokemonKillsSchema })
  kills?: PokemonKillsEntity;

  @Prop({ type: String, enum: POKEMON_STATUSES, required: true })
  status!: PokemonResultStatus;
}
export const PokemonResultStatsSchema = SchemaFactory.createForClass(
  PokemonResultStatsEntity,
);

@Schema({ _id: false })
export class MatchSideResultEntity {
  @Prop({ required: true, min: 0 })
  score!: number;

  @Prop({ type: Map, of: PokemonResultStatsSchema, default: {} })
  pokemon!: Map<string, PokemonResultStatsEntity>;
}
export const MatchSideResultSchema = SchemaFactory.createForClass(
  MatchSideResultEntity,
);

@Schema({ _id: false })
export class LeagueKoRefEntity {
  @Prop({ type: String, enum: MATCH_SIDES, required: true })
  team!: LeagueMatchupSide;

  @Prop({ type: String, required: true })
  pokemon!: string;
}
const LeagueKoRefSchema = SchemaFactory.createForClass(LeagueKoRefEntity);

@Schema({ _id: false })
export class LeagueKoEntity {
  @Prop({ type: LeagueKoRefSchema, required: true })
  victim!: LeagueKoRefEntity;

  @Prop({ type: LeagueKoRefSchema })
  attacker?: LeagueKoRefEntity;

  @Prop({ type: Boolean, default: false })
  indirect!: boolean;

  @Prop({ type: String, maxlength: KO_NOTE_MAX_LENGTH })
  note?: string;
}
const LeagueKoSchema = SchemaFactory.createForClass(LeagueKoEntity);

@Schema({ _id: false })
export class MatchResultEntity {
  @Prop({ trim: true })
  replay?: string;

  @Prop({ type: [LeagueKoSchema], default: undefined })
  kos?: LeagueKoEntity[];

  @Prop({ type: String, enum: MATCH_WINNERS, required: true })
  winner!: LeagueMatchupWinner;

  @Prop({ type: MatchSideResultSchema, required: true })
  side1!: MatchSideResultEntity;

  @Prop({ type: MatchSideResultSchema, required: true })
  side2!: MatchSideResultEntity;
}
export const MatchResultSchema = SchemaFactory.createForClass(
  MatchResultEntity,
);

@Schema({ _id: false })
export class ReportDisputeEntity {
  @Prop({ required: true })
  at!: Date;

  @Prop({ required: true, trim: true })
  reason!: string;
}
export const ReportDisputeSchema = SchemaFactory.createForClass(
  ReportDisputeEntity,
);

@Schema({ _id: false })
export class MatchupReportEntity {
  @Prop({ type: SchemaTypes.ObjectId, ref: "TeamEntity" })
  team?: Types.ObjectId;

  @Prop({ required: true })
  submittedBy!: string;

  @Prop({ default: () => new Date() })
  submittedAt!: Date;

  @Prop({ type: [MatchResultSchema], default: [] })
  results!: MatchResultEntity[];

  @Prop({ min: 0 })
  side1Score?: number;

  @Prop({ min: 0 })
  side2Score?: number;

  @Prop({ type: String, enum: MATCH_WINNERS })
  winner?: LeagueMatchupWinner;

  @Prop()
  forfeit?: boolean;

  @Prop({ trim: true })
  notes?: string;

  @Prop({ trim: true })
  side1Paste?: string;

  @Prop({ trim: true })
  side2Paste?: string;

  @Prop({ type: ReportDisputeSchema })
  dispute?: ReportDisputeEntity;
}
export const MatchupReportSchema = SchemaFactory.createForClass(
  MatchupReportEntity,
);

@Schema({ _id: false })
export class MatchSideSlotEntity {
  @Prop({ type: String, enum: ["seed", "winner", "loser"], required: true })
  type!: "seed" | "winner" | "loser";

  @Prop()
  seed?: number;

  @Prop()
  matchId?: string;
}
export const MatchSideSlotSchema = SchemaFactory.createForClass(
  MatchSideSlotEntity,
);

@Schema({ _id: false })
export class MatchSideEntity {
  @Prop({ type: SchemaTypes.ObjectId, ref: "TeamEntity" })
  team?: Types.ObjectId;

  @Prop({ type: MatchSideSlotSchema })
  slot?: MatchSideSlotEntity;

  @Prop({ trim: true })
  notes?: string;

  @Prop({ min: 0 })
  score?: number;

  @Prop({ trim: true })
  paste?: string;
}
export const MatchSideSchema = SchemaFactory.createForClass(MatchSideEntity);

export type LeagueMatchupDocument = HydratedDocument<LeagueMatchupEntity>;

@Schema({
  timestamps: true,
  collection: "leaguematchups",
})
export class LeagueMatchupEntity {
  @Prop({ required: true, unique: true, index: true, default: generateSlug })
  slug!: string;

  @Prop({ type: SchemaTypes.ObjectId, index: true })
  tournamentId?: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, index: true })
  round?: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: "StageEntity", index: true })
  stage?: Types.ObjectId;

  @Prop()
  position?: number;

  @Prop({ trim: true })
  label?: string;

  @Prop({ type: MatchSideSchema, required: true })
  side1!: MatchSideEntity;

  @Prop({ type: MatchSideSchema, required: true })
  side2!: MatchSideEntity;

  @Prop({ type: [MatchResultSchema], default: [] })
  results!: MatchResultEntity[];

  @Prop({ trim: true })
  notes?: string;

  @Prop()
  scheduledDate?: Date;

  @Prop({ type: Date })
  deadline?: Date | null;

  @Prop({ type: Date })
  remindedFor?: Date;

  @Prop()
  playedAt?: Date;

  @Prop({ type: String, enum: MATCH_WINNERS })
  winner?: LeagueMatchupWinner;

  @Prop()
  forfeit?: boolean;

  @Prop({ trim: true })
  forfeitReason?: string;

  @Prop({ type: String, enum: MATCH_STATUSES })
  status?: LeagueMatchupStatus;

  @Prop({ type: String, enum: MATCH_ADVANCEMENTS })
  advances?: LeagueMatchupAdvancement;

  @Prop({ type: MatchupReportSchema })
  report?: MatchupReportEntity;

  updatedAt?: Date;
}

export function playedAtAfter(
  matchup: Pick<LeagueMatchupEntity, "playedAt" | "winner" | "updatedAt">,
  submittedAt: Date,
): Date {
  if (matchup.playedAt) return matchup.playedAt;
  return (matchup.winner && matchup.updatedAt) || submittedAt;
}

export const LeagueMatchupSchema = SchemaFactory.createForClass(
  LeagueMatchupEntity,
);

LeagueMatchupSchema.index({ "side1.team": 1 });
LeagueMatchupSchema.index({ "side2.team": 1 });
LeagueMatchupSchema.index({ "side1.slot.matchId": 1 });
LeagueMatchupSchema.index({ "side2.slot.matchId": 1 });
