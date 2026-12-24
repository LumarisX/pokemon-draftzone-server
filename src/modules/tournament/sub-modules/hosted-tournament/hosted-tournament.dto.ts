import { TEAM_STATUSES, TeamStatus } from "@modules/team/team.schema";
import {
  SIGNUP_ACCESS_MODES,
  SIGNUP_QUESTION_TYPES,
  SignUpAccessMode,
  SignUpQuestionType,
  TOURNAMENT_VISIBILITIES,
  TournamentVisibility,
} from "./hosted-tournament.schema";
import { Platform, PLATFORMS } from "./platforms";
import { RULE_TOPICS, RulesShown, RuleTopic } from "./rules-page";
import { TRADE_APPROVERS, TradeApprover } from "./trade-settings";
import { DraftCountDto } from "@modules/tier-list/tier-list.dto";
import {
  CLOCK_MODES,
  ClockMode,
  MAX_BANK_SECONDS,
  MIN_TURN_SECONDS,
  PAUSE_MODES,
  PauseMode,
  SKIP_PENALTIES,
  SkipPenalty,
  TIMEOUT_ACTIONS,
  TimeoutAction,
} from "@modules/draft/domain/draft-clock";
import { TIME_OF_DAY } from "@modules/draft/domain/clock";
import {
  TOURNAMENT_APPLICATION_INTENTS,
  TOURNAMENT_APPLICATION_STATUSES,
  TournamentApplicationIntent,
  TournamentApplicationStatus,
} from "@modules/tournament-application/tournament-application.schema";
import {
  PHASE_TRANSITIONS,
  PhaseTransition,
} from "@modules/tournament/tournament-phase";
import { Transform, Type } from "class-transformer";
import { TIEBREAKERS, Tiebreaker } from "@modules/stage/domain/scoring";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsTimeZone,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { DISCORD_CHANNEL_KEYS, DiscordChannelKey } from "./discord-channels";

const trimString = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

const blankToUndefined = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() || undefined : value;

export const LOCKABLE_SECTIONS = ["draft", "standings"] as const;
export type LockableSection = (typeof LOCKABLE_SECTIONS)[number];

export const SIGN_UP_LIMITS = {
  name: 64,
  gameName: 32,
  teamName: 64,
  timezone: 64,
  logo: 256,
  experience: 500,
  reason: 500,
  answer: 2000,
  answerCount: 50,
} as const;

export class TeamIdentityRefDto {
  @ValidateIf((ref: TeamIdentityRefDto) => ref.saved === undefined)
  @IsString()
  @Length(1, 64)
  pack?: string;

  @ValidateIf((ref: TeamIdentityRefDto) => ref.saved === undefined)
  @IsString()
  @Length(1, 64)
  id?: string;

  @ValidateIf((ref: TeamIdentityRefDto) => ref.pack === undefined)
  @IsMongoId()
  saved?: string;
}

export class SignUpDto {
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(SIGN_UP_LIMITS.name)
  @IsOptional()
  name?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.gameName)
  gameName!: string;

  @ValidateIf((dto: SignUpDto) => !dto.identity)
  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.teamName)
  teamName?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.timezone)
  timezone!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.logo)
  @IsOptional()
  logo?: string;

  @ValidateNested()
  @Type(() => TeamIdentityRefDto)
  @IsOptional()
  identity?: TeamIdentityRefDto;

  @IsBoolean()
  confirm!: boolean;

  @IsIn(TOURNAMENT_APPLICATION_INTENTS)
  @IsOptional()
  intent?: TournamentApplicationIntent;

  @IsArray()
  @ArrayMaxSize(SIGN_UP_LIMITS.answerCount)
  @ValidateNested({ each: true })
  @Type(() => SignUpAnswerDto)
  @IsOptional()
  answers?: SignUpAnswerDto[];
}

export class SignUpAnswerDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  questionId!: string;

  @IsArray()
  @ArrayMaxSize(SIGN_UP_LIMITS.answerCount)
  @IsString({ each: true })
  @MaxLength(SIGN_UP_LIMITS.answer, { each: true })
  values!: string[];
}

export class SignUpQuestionDependencyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  questionId!: string;

  @IsString()
  @MaxLength(200)
  equals!: string;
}

export class SignUpQuestionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  label!: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  help?: string;

  @IsIn(SIGNUP_QUESTION_TYPES)
  type!: SignUpQuestionType;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  @IsOptional()
  options?: string[];

  @IsBoolean()
  required!: boolean;

  @IsInt()
  @Min(1)
  @Max(SIGN_UP_LIMITS.answer)
  @IsOptional()
  maxLength?: number;

  @ValidateNested()
  @Type(() => SignUpQuestionDependencyDto)
  @IsOptional()
  dependsOn?: SignUpQuestionDependencyDto;

  @IsBoolean()
  @IsOptional()
  archived?: boolean;
}

export class ReplaceCoachDto {
  @IsString()
  @MinLength(1)
  applicationId!: string;

  @IsString()
  @MinLength(1)
  @IsOptional()
  outgoingCoachId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.teamName)
  @IsOptional()
  teamName?: string;

  @IsString()
  @MaxLength(SIGN_UP_LIMITS.reason)
  @IsOptional()
  reason?: string;
}

export class DecideApplicationDto {
  @IsIn(TOURNAMENT_APPLICATION_STATUSES)
  status!: TournamentApplicationStatus;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.teamName)
  @IsOptional()
  teamName?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  poolSlug?: string;
}

export class SeatAtRandomDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  applicationIds!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  poolSlugs!: string[];
}

export class UpdateTeamDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.teamName)
  @IsOptional()
  teamName?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.logo)
  @IsOptional()
  logo?: string;

  @ValidateNested()
  @Type(() => TeamIdentityRefDto)
  @IsOptional()
  identity?: TeamIdentityRefDto;
}

export class UpdateCoachDetailsDto {
  @Transform(trimString)
  @IsString()
  @MaxLength(SIGN_UP_LIMITS.name)
  @IsOptional()
  name?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(SIGN_UP_LIMITS.gameName)
  @IsOptional()
  gameName?: string;

  @IsString()
  @MaxLength(SIGN_UP_LIMITS.timezone)
  @IsOptional()
  timezone?: string;

  @IsString()
  @MaxLength(SIGN_UP_LIMITS.experience)
  @IsOptional()
  experience?: string;
}

export class TeamAssignmentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  teamSlug!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  poolSlug?: string | null;

  @IsIn(TEAM_STATUSES)
  @IsOptional()
  status?: TeamStatus;

  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;
}

export class AssignTeamsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TeamAssignmentDto)
  assignments!: TeamAssignmentDto[];
}

export class RuleSectionDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(20000)
  body!: string;

  @IsIn(RULE_TOPICS)
  @IsOptional()
  topic?: RuleTopic;
}

export class RulesShownDto implements RulesShown {
  @IsBoolean()
  @IsOptional()
  platforms?: boolean;

  @IsBoolean()
  @IsOptional()
  overBudget?: boolean;

  @IsBoolean()
  @IsOptional()
  outsideTiers?: boolean;

  @IsBoolean()
  @IsOptional()
  skips?: boolean;

  @IsBoolean()
  @IsOptional()
  pause?: boolean;

  @IsBoolean()
  @IsOptional()
  hiddenPicks?: boolean;

  @IsBoolean()
  @IsOptional()
  takeBack?: boolean;

  @IsBoolean()
  @IsOptional()
  forfeit?: boolean;

  @IsBoolean()
  @IsOptional()
  tradeApproval?: boolean;

  @IsBoolean()
  @IsOptional()
  tradeDeadline?: boolean;

  @IsBoolean()
  @IsOptional()
  prizes?: boolean;
}

export class UpdateRulesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RuleSectionDto)
  ruleSections!: RuleSectionDto[];

  @ValidateNested()
  @Type(() => RulesShownDto)
  @IsOptional()
  shown?: RulesShownDto;
}

export class TierRequirementDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  tierId!: string;

  @IsInt()
  @Min(0)
  required!: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  max?: number | null;
}

export class PrizeShareDto {
  @IsInt()
  @Min(1)
  place!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  percent!: number;
}

const DISCORD_SNOWFLAKE = /^\d{17,20}$/;

export class TournamentDiscordSettingsDto {
  @Matches(DISCORD_SNOWFLAKE, { message: "coachRoleId must be a Discord ID" })
  @IsOptional()
  coachRoleId?: string;

  @Matches(DISCORD_SNOWFLAKE, {
    message: "signUpChannelId must be a Discord ID",
  })
  @IsOptional()
  signUpChannelId?: string;

  @Matches(DISCORD_SNOWFLAKE, {
    message: "resultsChannelId must be a Discord ID",
  })
  @IsOptional()
  resultsChannelId?: string | null;

  @Matches(DISCORD_SNOWFLAKE, {
    message: "tradesChannelId must be a Discord ID",
  })
  @IsOptional()
  tradesChannelId?: string | null;

  @Matches(DISCORD_SNOWFLAKE, {
    message: "roundsChannelId must be a Discord ID",
  })
  @IsOptional()
  roundsChannelId?: string | null;

  @IsBoolean()
  @IsOptional()
  autoGrantCoachRole?: boolean;
}

export class DiscordTestMessageDto {
  @IsIn(DISCORD_CHANNEL_KEYS)
  @IsOptional()
  channel?: DiscordChannelKey;
}

export class AdSkillLevelRangeDto {
  @IsString()
  @MaxLength(32)
  from!: string;

  @IsString()
  @MaxLength(32)
  to!: string;
}

export class TournamentAdSettingsDto {
  @ValidateNested()
  @Type(() => AdSkillLevelRangeDto)
  @IsOptional()
  skillLevelRange?: AdSkillLevelRangeDto;

  @IsIn(["0", "1", "2", "3", "4"])
  @IsOptional()
  prizeValue?: "0" | "1" | "2" | "3" | "4";
}

export const MAX_STANDINGS_POINTS = 10;

export class StandingsPointsDto {
  @IsInt()
  @Min(0)
  @Max(MAX_STANDINGS_POINTS)
  win!: number;

  @IsInt()
  @Min(0)
  @Max(MAX_STANDINGS_POINTS)
  draw!: number;

  @IsInt()
  @Min(0)
  @Max(MAX_STANDINGS_POINTS)
  loss!: number;
}

export class StandingsRulesDto {
  @ValidateNested()
  @Type(() => StandingsPointsDto)
  @IsOptional()
  points?: StandingsPointsDto;

  @IsArray()
  @IsIn(TIEBREAKERS, { each: true })
  @ArrayUnique()
  @ArrayMinSize(1)
  @ArrayMaxSize(TIEBREAKERS.length)
  @IsOptional()
  tiebreakers?: Tiebreaker[];
}

export class TournamentForfeitDto {
  @IsInt()
  @Min(0)
  gameDiff!: number;

  @IsInt()
  @Min(0)
  pokemonDiff!: number;
}

export class TournamentMatchSettingsDto {
  @IsBoolean()
  @IsOptional()
  chat?: boolean;

  @IsBoolean()
  @IsOptional()
  coachReporting?: boolean;

  @IsBoolean()
  @IsOptional()
  opponentApproval?: boolean;

  @IsBoolean()
  @IsOptional()
  requireReplays?: boolean;
}

export class TournamentTradeSettingsDto {
  @IsBoolean()
  @IsOptional()
  teams?: boolean;

  @IsBoolean()
  @IsOptional()
  freeAgents?: boolean;

  @IsIn(TRADE_APPROVERS)
  @IsOptional()
  approvedBy?: TradeApprover;
}

export class TournamentAutoStartDto {
  @IsBoolean()
  @IsOptional()
  drafts?: boolean;

  @IsBoolean()
  @IsOptional()
  rounds?: boolean;

  @IsBoolean()
  @IsOptional()
  roundsEarly?: boolean;
}

export class TournamentPauseHoursDto {
  @IsIn(PAUSE_MODES)
  mode!: PauseMode;

  @Matches(TIME_OF_DAY)
  start!: string;

  @Matches(TIME_OF_DAY)
  end!: string;

  @ValidateIf((dto: TournamentPauseHoursDto) => dto.mode === "fixed")
  @IsTimeZone()
  timezone?: string;
}

export class TournamentBankDto {
  @IsInt()
  @Min(MIN_TURN_SECONDS)
  @Max(MAX_BANK_SECONDS)
  @IsOptional()
  start?: number;

  @IsInt()
  @Min(0)
  @Max(MAX_BANK_SECONDS)
  @IsOptional()
  perPick?: number;

  @ValidateIf((_dto, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(MIN_TURN_SECONDS)
  @Max(MAX_BANK_SECONDS)
  max?: number | null;

  @ValidateIf((_dto, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(MIN_TURN_SECONDS)
  @Max(MAX_BANK_SECONDS)
  turnLimit?: number | null;
}

export class TournamentDraftClockDto {
  @IsIn(CLOCK_MODES)
  @IsOptional()
  mode?: ClockMode;

  @IsIn(TIMEOUT_ACTIONS)
  @IsOptional()
  onTimeout?: TimeoutAction;

  @IsIn(SKIP_PENALTIES)
  @IsOptional()
  skipPenalty?: SkipPenalty;

  @IsBoolean()
  @IsOptional()
  penaltyWearsOff?: boolean;

  @ValidateNested()
  @Type(() => TournamentPauseHoursDto)
  @IsOptional()
  pauseHours?: TournamentPauseHoursDto;

  @ValidateNested()
  @Type(() => TournamentBankDto)
  @IsOptional()
  bank?: TournamentBankDto;
}

export class UpdateHostedTournamentSettingsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @IsOptional()
  name?: string;

  @IsString()
  @MaxLength(5000)
  @IsOptional()
  description?: string;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  signUpDeadline?: Date;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  draftStart?: Date;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  draftEnd?: Date;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  seasonStart?: Date;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  seasonEnd?: Date;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  discord?: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  logo?: string | null;

  @IsArray()
  @IsIn(PLATFORMS, { each: true })
  @ArrayUnique()
  @ArrayMaxSize(PLATFORMS.length)
  @IsOptional()
  platforms?: Platform[];

  @ValidateNested()
  @Type(() => TournamentDiscordSettingsDto)
  @IsOptional()
  discordSettings?: TournamentDiscordSettingsDto;

  @ValidateNested()
  @Type(() => TournamentForfeitDto)
  @IsOptional()
  forfeit?: TournamentForfeitDto;

  @IsIn(["pokemon", "game"])
  @IsOptional()
  diffMode?: "pokemon" | "game";

  @ValidateNested()
  @Type(() => StandingsRulesDto)
  @IsOptional()
  standingsRules?: StandingsRulesDto;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  tierListId?: string;

  @ValidateNested()
  @Type(() => DraftCountDto)
  @IsOptional()
  draftCount?: DraftCountDto;

  @IsInt()
  @Min(0)
  @Max(100000)
  @IsOptional()
  pointTotal?: number | null;

  @IsBoolean()
  @IsOptional()
  enforceBudget?: boolean;

  @IsBoolean()
  @IsOptional()
  enforceTierLimits?: boolean;

  @IsInt()
  @Min(1)
  @Max(100000)
  @IsOptional()
  maxTeams?: number | null;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SignUpQuestionDto)
  @IsOptional()
  signUpQuestions?: SignUpQuestionDto[];

  @IsIn(SIGNUP_ACCESS_MODES)
  @IsOptional()
  signUpAccess?: SignUpAccessMode;

  @IsIn(TOURNAMENT_VISIBILITIES)
  @IsOptional()
  visibility?: TournamentVisibility;

  @IsBoolean()
  @IsOptional()
  advertised?: boolean;

  @IsBoolean()
  @IsOptional()
  requireDiscord?: boolean;

  @IsInt()
  @Min(0)
  @Max(100000)
  @IsOptional()
  tradePointLimit?: number | null;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TierRequirementDto)
  @IsOptional()
  tierRequirements?: TierRequirementDto[];

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PrizeShareDto)
  @IsOptional()
  prizeSplit?: PrizeShareDto[];

  @ValidateNested()
  @Type(() => TournamentAdSettingsDto)
  @IsOptional()
  adSettings?: TournamentAdSettingsDto;

  @ValidateNested()
  @Type(() => TournamentMatchSettingsDto)
  @IsOptional()
  matchSettings?: TournamentMatchSettingsDto;

  @ValidateNested()
  @Type(() => TournamentTradeSettingsDto)
  @IsOptional()
  tradeSettings?: TournamentTradeSettingsDto;

  @ValidateNested()
  @Type(() => TournamentAutoStartDto)
  @IsOptional()
  autoStart?: TournamentAutoStartDto;

  @ValidateNested()
  @Type(() => TournamentDraftClockDto)
  @IsOptional()
  draftClock?: TournamentDraftClockDto;

  @IsArray()
  @ArrayMaxSize(200)
  @IsIn(LOCKABLE_SECTIONS, { each: true })
  @IsOptional()
  unlocked?: LockableSection[];

  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;
}

export class LeaveTournamentDto {
  @IsString()
  @MaxLength(300)
  reason!: string;
}

export class PhaseTransitionDto {
  @IsIn(PHASE_TRANSITIONS)
  action!: PhaseTransition;

  @IsIn(TOURNAMENT_VISIBILITIES)
  @IsOptional()
  visibility?: TournamentVisibility;

  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;
}

export class CreateTournamentDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsDate()
  @Type(() => Date)
  @IsOptional()
  signUpDeadline?: Date;

  @IsIn(["pokemon", "game"])
  @IsOptional()
  diffMode?: "pokemon" | "game";

  @ValidateNested()
  @Type(() => DraftCountDto)
  @IsOptional()
  draftCount?: DraftCountDto;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  copyFrom?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  tierListFrom?: string | null;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  tierListSlug?: string;

  @IsBoolean()
  @IsOptional()
  organizersCanEditTierList?: boolean;
}

export class TournamentAccessDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  token!: string;
}

export class OrganizerInviteTokenDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  token!: string;
}
