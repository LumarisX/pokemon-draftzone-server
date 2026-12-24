import { generateSlug } from "@core/slug";
import {
  CLOCK_MODES,
  ClockMode,
  DEFAULT_SKIP_PENALTY,
  PAUSE_MODES,
  PauseMode,
  SKIP_PENALTIES,
  SkipPenalty,
  TIMEOUT_ACTIONS,
  TimeoutAction,
} from "@modules/draft/domain/draft-clock";
import {
  PICKS_VISIBLE_TO,
  PicksVisibleTo,
} from "@modules/draft/domain/pick-visibility";
import {
  ORDER_PROGRESSIONS,
  OrderProgression,
} from "@modules/draft/domain/progression";
import { LeagueEntity } from "@modules/league/league.schema";
import { TIEBREAKERS, Tiebreaker } from "@modules/stage/domain/scoring";
import {
  TOURNAMENT_PHASES,
  TournamentPhase,
} from "@modules/tournament/tournament-phase";
import {
  DraftCountEntity,
  DraftCountSchema,
} from "@modules/tier-list/tier-list.schema";
import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, SchemaTypes, Types } from "mongoose";
import { Platform, PLATFORMS } from "./platforms";
import { RULE_TOPICS, type RulesShown, type RuleTopic } from "./rules-page";
import { TRADE_APPROVERS, TradeApprover } from "./trade-settings";
import { tournamentReadCache } from "./tournament-read-cache";

@Schema({ _id: false })
export class TierListPinEntity {
  @Prop({ required: true })
  version!: number;

  @Prop({ required: true })
  format!: string;

  @Prop({ required: true })
  ruleset!: string;
}
export const TierListPinSchema =
  SchemaFactory.createForClass(TierListPinEntity);

@Schema({ _id: false })
export class FinalOrganizerEntity {
  @Prop({ required: true })
  sub!: string;

  @Prop({ default: false })
  owner!: boolean;
}
export const FinalOrganizerSchema =
  SchemaFactory.createForClass(FinalOrganizerEntity);

@Schema({ _id: false })
export class TierRequirementEntity {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  tierId!: Types.ObjectId;

  @Prop({ required: true })
  required!: number;

  @Prop()
  max?: number;
}
export const TierRequirementSchema = SchemaFactory.createForClass(
  TierRequirementEntity,
);

@Schema({ _id: false })
export class PrizeShareEntity {
  @Prop({ required: true })
  place!: number;

  @Prop({ required: true })
  percent!: number;
}
export const PrizeShareSchema = SchemaFactory.createForClass(PrizeShareEntity);

@Schema()
export class TournamentRoundEntity {
  _id!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop()
  matchDeadline?: Date;

  @Prop()
  tradeDeadline?: Date;
}
export const TournamentRoundSchema = SchemaFactory.createForClass(
  TournamentRoundEntity,
);

@Schema({ _id: false })
export class TournamentTradePokemonEntity {
  @Prop({ required: true })
  id!: string;

  @Prop({ type: [String], default: undefined })
  addons?: string[];
}
export const TournamentTradePokemonSchema = SchemaFactory.createForClass(
  TournamentTradePokemonEntity,
);

@Schema({ _id: false })
export class TournamentTradeSideEntity {
  @Prop({ type: SchemaTypes.ObjectId, ref: "TeamEntity" })
  team?: Types.ObjectId;

  @Prop({ type: [TournamentTradePokemonSchema], required: true })
  pokemon!: TournamentTradePokemonEntity[];

  @Prop({ default: 0 })
  tradePoints?: number;
}
export const TournamentTradeSideSchema = SchemaFactory.createForClass(
  TournamentTradeSideEntity,
);

@Schema()
export class TournamentTradeEntity {
  _id!: Types.ObjectId;

  @Prop({ type: TournamentTradeSideSchema, required: true })
  side1!: TournamentTradeSideEntity;

  @Prop({ type: TournamentTradeSideSchema, required: true })
  side2!: TournamentTradeSideEntity;

  @Prop({ default: () => new Date(), required: true })
  timestamp!: Date;

  @Prop()
  activeRound?: number;

  @Prop({ type: SchemaTypes.ObjectId })
  activeRoundId?: Types.ObjectId;

  @Prop({
    type: String,
    enum: ["PENDING", "APPROVED", "REJECTED"],
    default: "APPROVED",
  })
  status!: "PENDING" | "APPROVED" | "REJECTED";

  @Prop()
  submittedBy?: string;

  @Prop()
  resolvedBy?: string;

  @Prop({ type: SchemaTypes.ObjectId })
  proposedBy?: Types.ObjectId;

  @Prop()
  agreedAt?: Date;
}
export const TournamentTradeSchema = SchemaFactory.createForClass(
  TournamentTradeEntity,
);

@Schema({ _id: false })
export class TournamentRuleEntity {
  @Prop({ default: "" })
  title!: string;

  @Prop({ default: "" })
  body!: string;

  @Prop({ type: String, enum: RULE_TOPICS })
  topic?: RuleTopic;
}
export const TournamentRuleSchema =
  SchemaFactory.createForClass(TournamentRuleEntity);

export const SIGNUP_ACCESS_MODES = ["open", "invite", "closed"] as const;

export type SignUpAccessMode = (typeof SIGNUP_ACCESS_MODES)[number];

export const TOURNAMENT_VISIBILITIES = ["public", "private"] as const;

export type TournamentVisibility = (typeof TOURNAMENT_VISIBILITIES)[number];

@Schema({ _id: false })
export class TournamentViewerEntity {
  @Prop({ required: true })
  sub!: string;

  @Prop({ required: true, default: () => new Date() })
  at!: Date;
}
export const TournamentViewerSchema = SchemaFactory.createForClass(
  TournamentViewerEntity,
);

export const SIGNUP_QUESTION_TYPES = [
  "short",
  "long",
  "choice",
  "multi",
  "boolean",
] as const;

export type SignUpQuestionType = (typeof SIGNUP_QUESTION_TYPES)[number];

@Schema({ _id: false })
export class SignUpQuestionDependencyEntity {
  @Prop({ required: true })
  questionId!: string;

  @Prop({ required: true })
  equals!: string;
}
export const SignUpQuestionDependencySchema = SchemaFactory.createForClass(
  SignUpQuestionDependencyEntity,
);

@Schema({ _id: false })
export class SignUpQuestionEntity {
  @Prop({ required: true })
  id!: string;

  @Prop({ required: true })
  label!: string;

  @Prop()
  help?: string;

  @Prop({ type: String, enum: SIGNUP_QUESTION_TYPES, required: true })
  type!: SignUpQuestionType;

  @Prop({ type: [String], default: [] })
  options!: string[];

  @Prop({ required: true, default: false })
  required!: boolean;

  @Prop()
  maxLength?: number;

  @Prop({ type: SignUpQuestionDependencySchema })
  dependsOn?: SignUpQuestionDependencyEntity;

  @Prop({ required: true, default: false })
  archived!: boolean;
}
export const SignUpQuestionSchema =
  SchemaFactory.createForClass(SignUpQuestionEntity);

@Schema({ _id: false })
export class TournamentDiscordSettingsEntity {
  @Prop()
  guildId?: string;

  @Prop()
  coachRoleId?: string;

  @Prop()
  signUpChannelId?: string;

  @Prop()
  resultsChannelId?: string;

  @Prop()
  tradesChannelId?: string;

  @Prop()
  roundsChannelId?: string;

  @Prop({ default: true })
  autoGrantCoachRole!: boolean;

  @Prop()
  guildName?: string;

  @Prop()
  linkedAt?: Date;

  @Prop()
  linkedBy?: string;
}
export const TournamentDiscordSettingsSchema = SchemaFactory.createForClass(
  TournamentDiscordSettingsEntity,
);

@Schema({ _id: false })
export class TournamentAdSkillLevelRangeEntity {
  @Prop({ required: true })
  from!: string;

  @Prop({ required: true })
  to!: string;
}
export const TournamentAdSkillLevelRangeSchema = SchemaFactory.createForClass(
  TournamentAdSkillLevelRangeEntity,
);

@Schema({ _id: false })
export class TournamentAdSettingsEntity {
  @Prop({ type: TournamentAdSkillLevelRangeSchema })
  skillLevelRange?: TournamentAdSkillLevelRangeEntity;

  @Prop({ type: String, enum: ["0", "1", "2", "3", "4"] })
  prizeValue?: "0" | "1" | "2" | "3" | "4";
}
export const TournamentAdSettingsSchema = SchemaFactory.createForClass(
  TournamentAdSettingsEntity,
);

@Schema({ _id: false })
export class TournamentForfeitEntity {
  @Prop({ required: true, default: 0 })
  gameDiff!: number;

  @Prop({ required: true, default: 0 })
  pokemonDiff!: number;
}
export const TournamentForfeitSchema = SchemaFactory.createForClass(
  TournamentForfeitEntity,
);

@Schema({ _id: false })
export class StandingsPointsEntity {
  @Prop({ required: true, min: 0 })
  win!: number;

  @Prop({ required: true, min: 0 })
  draw!: number;

  @Prop({ required: true, min: 0 })
  loss!: number;
}
export const StandingsPointsSchema = SchemaFactory.createForClass(
  StandingsPointsEntity,
);

@Schema({ _id: false })
export class StandingsRulesEntity {
  @Prop({ type: StandingsPointsSchema })
  points?: StandingsPointsEntity;

  @Prop({ type: [String], enum: TIEBREAKERS, default: undefined })
  tiebreakers?: Tiebreaker[];
}
export const StandingsRulesSchema = SchemaFactory.createForClass(
  StandingsRulesEntity,
);

@Schema({ _id: false })
export class TournamentMatchSettingsEntity {
  @Prop({ default: true })
  chat!: boolean;

  @Prop({ default: true })
  coachReporting!: boolean;

  @Prop({ default: false })
  opponentApproval!: boolean;

  @Prop({ default: false })
  requireReplays!: boolean;
}
export const TournamentMatchSettingsSchema = SchemaFactory.createForClass(
  TournamentMatchSettingsEntity,
);

@Schema({ _id: false })
export class TournamentTradeSettingsEntity {
  @Prop({ default: true })
  teams!: boolean;

  @Prop({ default: true })
  freeAgents!: boolean;

  @Prop({ type: String, enum: TRADE_APPROVERS, default: "organizers" })
  approvedBy!: TradeApprover;
}
export const TournamentTradeSettingsSchema = SchemaFactory.createForClass(
  TournamentTradeSettingsEntity,
);

@Schema({ _id: false })
export class TournamentAutoStartEntity {
  @Prop({ default: false })
  drafts!: boolean;

  @Prop({ default: false })
  rounds!: boolean;

  @Prop({ default: false })
  roundsEarly!: boolean;
}
export const TournamentAutoStartSchema = SchemaFactory.createForClass(
  TournamentAutoStartEntity,
);

@Schema({ _id: false })
export class TournamentLiveRoundSetEntity {
  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ default: false })
  back!: boolean;
}
export const TournamentLiveRoundSetSchema = SchemaFactory.createForClass(
  TournamentLiveRoundSetEntity,
);

@Schema({ _id: false })
export class TournamentPauseHoursEntity {
  @Prop({ type: String, enum: PAUSE_MODES, default: "off" })
  mode!: PauseMode;

  @Prop({ type: String })
  start!: string;

  @Prop({ type: String })
  end!: string;

  @Prop({ type: String })
  timezone?: string;
}
export const TournamentPauseHoursSchema = SchemaFactory.createForClass(
  TournamentPauseHoursEntity,
);

@Schema({ _id: false })
export class TournamentBankEntity {
  @Prop({ type: Number })
  start!: number;

  @Prop({ type: Number, default: 0 })
  perPick!: number;

  @Prop({ type: Number })
  max?: number;

  @Prop({ type: Number })
  turnLimit?: number;
}
export const TournamentBankSchema =
  SchemaFactory.createForClass(TournamentBankEntity);

@Schema({ _id: false })
export class TournamentDraftClockEntity {
  @Prop({ type: String, enum: CLOCK_MODES, default: "turn" })
  mode!: ClockMode;

  @Prop({ type: String, enum: TIMEOUT_ACTIONS, default: "skip" })
  onTimeout!: TimeoutAction;

  @Prop({ type: String, enum: SKIP_PENALTIES, default: DEFAULT_SKIP_PENALTY })
  skipPenalty!: SkipPenalty;

  @Prop({ default: false })
  penaltyWearsOff!: boolean;

  @Prop({ type: TournamentPauseHoursSchema })
  pauseHours?: TournamentPauseHoursEntity;

  @Prop({ type: TournamentBankSchema })
  bank?: TournamentBankEntity;
}
export const TournamentDraftClockSchema = SchemaFactory.createForClass(
  TournamentDraftClockEntity,
);

@Schema({ _id: false })
export class TournamentPoolRulesEntity {
  @Prop({ type: Boolean })
  sequentialTurns?: boolean;

  @Prop({ type: String, enum: ORDER_PROGRESSIONS })
  orderProgression?: OrderProgression;

  @Prop({ type: Boolean })
  noTimer?: boolean;

  @Prop({ type: Number })
  timerLength?: number;

  @Prop({ type: Date })
  draftStart?: Date;

  @Prop({ type: Date })
  draftEnd?: Date;

  @Prop({ type: Boolean })
  allowDuplicates?: boolean;

  @Prop({ type: Boolean })
  allowRemovals?: boolean;

  @Prop({ type: String, enum: PICKS_VISIBLE_TO })
  picksVisibleTo?: PicksVisibleTo;

  @Prop({ type: String })
  channelId?: string;
}
export const TournamentPoolRulesSchema = SchemaFactory.createForClass(
  TournamentPoolRulesEntity,
);

export type HostedTournamentDocument = HydratedDocument<HostedTournamentEntity>;

@Schema({
  timestamps: true,
  collection: "leaguetournaments",
})
export class HostedTournamentEntity {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, unique: true, index: true, default: generateSlug })
  slug!: string;

  @Prop()
  description?: string;

  @Prop({ required: true })
  signUpDeadline!: Date;

  @Prop()
  draftStart?: Date;

  @Prop()
  draftEnd?: Date;

  @Prop()
  seasonStart?: Date;

  @Prop()
  seasonEnd?: Date;

  @Prop({
    type: SchemaTypes.ObjectId,
    ref: LeagueEntity.name,
    required: true,
    index: true,
  })
  league!: Types.ObjectId;

  @Prop({ type: [FinalOrganizerSchema], default: undefined })
  finalOrganizers?: FinalOrganizerEntity[];

  @Prop({ type: SchemaTypes.ObjectId })
  tierList?: Types.ObjectId;

  @Prop({ type: TierListPinSchema, default: undefined })
  tierListPin?: TierListPinEntity;

  @Prop({ type: [TournamentRuleSchema], default: [] })
  rules!: TournamentRuleEntity[];

  @Prop({ type: Object })
  rulesShown?: RulesShown;

  @Prop()
  logo?: string;

  @Prop()
  discord?: string;

  @Prop({ type: [String], enum: PLATFORMS, default: undefined })
  platforms?: Platform[];

  @Prop({ type: TournamentDiscordSettingsSchema })
  discordSettings?: TournamentDiscordSettingsEntity;

  @Prop({ type: [SchemaTypes.ObjectId], ref: "StageEntity", default: [] })
  stages!: Types.ObjectId[];

  @Prop({ default: -1 })
  currentStageIndex!: number;

  @Prop({ type: [TournamentRoundSchema], default: [] })
  rounds!: TournamentRoundEntity[];

  @Prop({ default: -1 })
  currentRoundIndex!: number;

  @Prop({ type: TournamentLiveRoundSetSchema })
  liveRoundSet?: TournamentLiveRoundSetEntity;

  @Prop({ type: [TournamentTradeSchema], default: [] })
  trades!: TournamentTradeEntity[];

  @Prop({ default: 0 })
  tradesVersion!: number;

  @Prop({ default: 0 })
  rosterVersion!: number;

  @Prop({ type: TournamentForfeitSchema, required: true })
  forfeit!: TournamentForfeitEntity;

  @Prop({ type: String, enum: ["pokemon", "game"], required: true })
  diffMode!: "pokemon" | "game";

  @Prop({ type: StandingsRulesSchema })
  standingsRules?: StandingsRulesEntity;

  @Prop({ type: DraftCountSchema, required: true })
  draftCount!: DraftCountEntity;

  @Prop()
  pointTotal?: number;

  @Prop({ type: Boolean })
  enforceBudget?: boolean;

  @Prop({ type: Boolean })
  enforceTierLimits?: boolean;

  @Prop()
  maxTeams?: number;

  @Prop({ type: [SignUpQuestionSchema], default: [] })
  signUpQuestions!: SignUpQuestionEntity[];

  @Prop({
    type: String,
    enum: SIGNUP_ACCESS_MODES,
    required: true,
    default: "open",
  })
  signUpAccess!: SignUpAccessMode;

  @Prop({
    type: String,
    enum: TOURNAMENT_VISIBILITIES,
    required: true,
    default: "public",
  })
  visibility!: TournamentVisibility;

  @Prop({ type: Boolean, default: false })
  advertised?: boolean;

  @Prop({ type: [TournamentViewerSchema], default: [] })
  viewers!: TournamentViewerEntity[];

  @Prop({ type: Boolean })
  requireDiscord?: boolean;

  @Prop()
  signUpToken?: string;

  @Prop()
  signUpTokenRotatedAt?: Date;

  @Prop()
  tradePointLimit?: number;

  @Prop({ type: [TierRequirementSchema], default: [] })
  tierRequirements!: TierRequirementEntity[];

  @Prop({ type: [PrizeShareSchema], default: [] })
  prizeSplit!: PrizeShareEntity[];

  @Prop()
  archived?: boolean;

  @Prop({
    type: String,
    enum: TOURNAMENT_PHASES,
    required: true,
    default: "setup",
  })
  phase!: TournamentPhase;

  @Prop()
  completedAt?: Date;

  @Prop()
  firstResultAt?: Date;

  @Prop({ type: TournamentAdSettingsSchema })
  adSettings?: TournamentAdSettingsEntity;

  @Prop({ type: TournamentMatchSettingsSchema })
  matchSettings?: TournamentMatchSettingsEntity;

  @Prop({ type: TournamentTradeSettingsSchema })
  tradeSettings?: TournamentTradeSettingsEntity;

  @Prop({ type: TournamentAutoStartSchema })
  autoStart?: TournamentAutoStartEntity;

  @Prop({ type: TournamentDraftClockSchema })
  draftClock?: TournamentDraftClockEntity;

  @Prop({ type: TournamentPoolRulesSchema })
  poolRules?: TournamentPoolRulesEntity;

  @Prop({ default: 0 })
  logSeq!: number;

  createdAt?: Date;
}

export const HostedTournamentSchema = SchemaFactory.createForClass(
  HostedTournamentEntity,
);

HostedTournamentSchema.index({ advertised: 1, signUpDeadline: 1 });

const clearTournamentReads = () => tournamentReadCache.clear();
HostedTournamentSchema.post("save", clearTournamentReads);
HostedTournamentSchema.post(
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
HostedTournamentSchema.post("insertMany", clearTournamentReads);
HostedTournamentSchema.post("bulkWrite", clearTournamentReads);
