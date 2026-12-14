import { TournamentPhase, TOURNAMENT_PHASES } from "@modules/tournament/tournament-phase";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

export const TEAM_DROP_SOURCES = ["coach", "organizer"] as const;

export type TeamDropSource = (typeof TEAM_DROP_SOURCES)[number];

export type TeamDropDocument = HydratedDocument<TeamDropEntity>;

@Schema({ timestamps: true, collection: "teamdrops" })
export class TeamDropEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true, index: true })
  tournamentId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  leagueId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, required: true })
  teamId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  coach!: string;

  @Prop({ required: true })
  teamName!: string;

  @Prop({ type: String, enum: TEAM_DROP_SOURCES, required: true })
  source!: TeamDropSource;

  @Prop({ required: true })
  droppedBy!: string;

  @Prop({ type: String, enum: TOURNAMENT_PHASES, required: true })
  phase!: TournamentPhase;

  @Prop()
  reason?: string;

  @Prop({ required: true, default: () => new Date() })
  droppedAt!: Date;

  @Prop()
  restoredAt?: Date;

  @Prop()
  restoredBy?: string;
}

export const TeamDropSchema = SchemaFactory.createForClass(TeamDropEntity);

TeamDropSchema.index({ teamId: 1, droppedAt: -1 });
