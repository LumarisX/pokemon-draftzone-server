import { generateSlug } from "@core/slug";
import { tournamentReadCache } from "@modules/tournament/sub-modules/hosted-tournament/tournament-read-cache";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

export type LeagueDocument = HydratedDocument<LeagueEntity>;

@Schema({ _id: false })
export class LeagueOrganizerEntity {
  @Prop({ required: true })
  sub!: string;

  @Prop({ required: true })
  name!: string;
}

const LeagueOrganizerSchema = SchemaFactory.createForClass(
  LeagueOrganizerEntity,
);

@Schema({
  timestamps: true,
  collection: "leagues",
})
export class LeagueEntity {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, unique: true, index: true, default: generateSlug })
  slug!: string;

  @Prop()
  description?: string;

  @Prop({ required: true })
  owner!: string;

  @Prop()
  ownerName?: string;

  @Prop({ type: [LeagueOrganizerSchema], default: [] })
  organizers!: LeagueOrganizerEntity[];

  @Prop()
  logo?: string;

  @Prop({ default: false })
  listed?: boolean;
}

export const LeagueSchema = SchemaFactory.createForClass(LeagueEntity);
LeagueSchema.index({ "organizers.sub": 1 });

const clearTournamentReads = () => tournamentReadCache.clear();
LeagueSchema.post("save", clearTournamentReads);
LeagueSchema.post(
  [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "findOneAndReplace",
    "replaceOne",
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
  ],
  clearTournamentReads,
);
