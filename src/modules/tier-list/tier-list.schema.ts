import { generateSlug } from "@core/slug";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";

@Schema({ _id: false })
export class TierListPokemonAddonEntity {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  cost!: number;

  @Prop()
  notes?: string;
}
export const TierListPokemonAddonSchema = SchemaFactory.createForClass(
  TierListPokemonAddonEntity,
);

@Schema({ _id: false })
export class TierListPokemonEntity {
  @Prop({ required: true })
  name!: string;

  @Prop({ type: SchemaTypes.ObjectId })
  tierId?: Types.ObjectId;

  @Prop()
  notes?: string;

  @Prop({ type: [TierListPokemonAddonSchema], default: undefined })
  addons?: TierListPokemonAddonEntity[];

  @Prop()
  banned?: boolean;

  @Prop({ type: [String], default: undefined })
  formes?: string[];

  @Prop({ type: [String], default: undefined })
  bannedAbilities?: string[];
}
export const TierListPokemonSchema = SchemaFactory.createForClass(
  TierListPokemonEntity,
);

@Schema()
export class TierEntity {
  _id!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  cost!: number;

  @Prop()
  color?: string;
}
export const TierSchema = SchemaFactory.createForClass(TierEntity);

@Schema({ _id: false })
export class DraftCountEntity {
  @Prop({ required: true })
  min!: number;

  @Prop({ required: true })
  max!: number;
}
export const DraftCountSchema = SchemaFactory.createForClass(DraftCountEntity);

@Schema({ _id: false })
export class TierListBannedEntity {
  @Prop({ type: [String], default: [] })
  moves!: string[];

  @Prop({ type: [String], default: [] })
  abilities!: string[];
}
export const TierListBannedSchema =
  SchemaFactory.createForClass(TierListBannedEntity);

export const TIER_LIST_VISIBILITIES = ["private", "unlisted", "public"] as const;
export type TierListVisibility = (typeof TIER_LIST_VISIBILITIES)[number];

@Schema({ _id: false })
export class TierListSettingsEntity {
  @Prop({ required: true, default: false })
  isPublic!: boolean;

  @Prop({ type: String, enum: TIER_LIST_VISIBILITIES })
  visibility?: TierListVisibility;

  @Prop()
  shareToken?: string;
}
export const TierListSettingsSchema = SchemaFactory.createForClass(
  TierListSettingsEntity,
);

export const TIER_LIST_OWNER_KINDS = ["user", "league"] as const;
export type TierListOwnerKind = (typeof TIER_LIST_OWNER_KINDS)[number];

@Schema({ _id: false })
export class TierListOwnerEntity {
  @Prop({ type: String, enum: TIER_LIST_OWNER_KINDS, required: true })
  kind!: TierListOwnerKind;

  @Prop()
  sub?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: "LeagueEntity" })
  league?: Types.ObjectId;
}
export const TierListOwnerSchema =
  SchemaFactory.createForClass(TierListOwnerEntity);

export function ownedByUser(sub: string) {
  return { "owner.kind": { $eq: "user" as const }, "owner.sub": { $eq: sub } };
}

export type TierListDocument = HydratedDocument<TierListEntity>;

@Schema({
  timestamps: true,
  collection: "leaguetierlists",
})
export class TierListEntity {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, unique: true, index: true, default: generateSlug })
  slug!: string;

  @Prop()
  description?: string;

  @Prop({ required: true })
  createdBy!: string;

  @Prop({ type: TierListOwnerSchema, required: true })
  owner!: TierListOwnerEntity;

  @Prop({ type: SchemaTypes.ObjectId, ref: "TierListEntity" })
  copiedFrom?: Types.ObjectId;

  @Prop()
  copiedFromVersion?: number;

  @Prop({ type: SchemaTypes.ObjectId, ref: "HostedTournamentEntity" })
  tournament?: Types.ObjectId;

  @Prop()
  retiredAt?: Date;

  @Prop({ default: 0 })
  forkCount!: number;

  @Prop({ default: 0 })
  useCount!: number;

  @Prop({ default: 0 })
  version!: number;

  @Prop({ type: [String], default: [] })
  tags!: string[];

  @Prop({ default: false })
  featured!: boolean;

  @Prop({ default: false })
  official!: boolean;

  @Prop({ type: Map, of: TierListPokemonSchema, default: {} })
  pokemon!: Map<string, TierListPokemonEntity>;

  @Prop({ type: [TierSchema], default: [] })
  tiers!: TierEntity[];

  @Prop({
    type: TierListBannedSchema,
    default: () => ({ moves: [], abilities: [] }),
  })
  banned!: TierListBannedEntity;

  @Prop({ required: true })
  format!: string;

  @Prop({ required: true })
  ruleset!: string;

  @Prop({
    type: TierListSettingsSchema,
    required: true,
    default: () => ({ isPublic: false }),
  })
  settings!: TierListSettingsEntity;

  createdAt?: Date;
  updatedAt?: Date;
}

export const TierListSchema = SchemaFactory.createForClass(TierListEntity);

TierListSchema.index({ "settings.isPublic": 1, format: 1, ruleset: 1 });
TierListSchema.index({ createdBy: 1 });
TierListSchema.index({ "owner.kind": 1, "owner.sub": 1 });
TierListSchema.index({ "owner.league": 1 });
TierListSchema.index({ tournament: 1 });
TierListSchema.index({ featured: 1, "settings.isPublic": 1 });
TierListSchema.index({ official: 1, "settings.isPublic": 1 });
TierListSchema.index({ tags: 1 });
TierListSchema.index({ copiedFrom: 1 });
