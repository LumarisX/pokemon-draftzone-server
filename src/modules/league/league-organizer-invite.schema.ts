import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";
import { LeagueEntity } from "./league.schema";

export type LeagueOrganizerInviteDocument =
  HydratedDocument<LeagueOrganizerInviteEntity>;

@Schema({ timestamps: true, collection: "leagueorganizerinvites" })
export class LeagueOrganizerInviteEntity {
  @Prop({
    type: SchemaTypes.ObjectId,
    ref: LeagueEntity.name,
    required: true,
    index: true,
  })
  leagueId!: Types.ObjectId;

  @Prop({ required: true, unique: true })
  tokenHash!: string;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  createdBy!: string;

  @Prop({ required: true })
  expiresAt!: Date;

  @Prop()
  acceptedBy?: string;

  @Prop()
  acceptedAt?: Date;

  createdAt?: Date;
}

export const LeagueOrganizerInviteSchema = SchemaFactory.createForClass(
  LeagueOrganizerInviteEntity,
);
