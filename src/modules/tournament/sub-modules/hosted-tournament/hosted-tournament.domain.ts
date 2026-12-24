import {
  SignUpAccessMode,
  SignUpQuestionEntity,
  TournamentVisibility,
} from "./hosted-tournament.schema";
import { getFormat, Format } from "@core/data/formats/formats";
import { getRuleset, Ruleset } from "@core/data/rulesets/rulesets";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  resolveStandingsRules,
  StoredStandingsRules,
} from "@modules/stage/domain/scoring";
import { StageDocument } from "@modules/stage/stage.schema";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { DraftCount } from "@modules/tier-list/tier-list.domain";
import {
  DraftClockRules,
  draftClockRules,
} from "@modules/draft/domain/draft-clock";
import { PoolRules } from "@modules/draft/domain/pool-rules";
import { LiveRoundSet } from "@modules/stage/domain/round-start";
import {
  rolesOf,
  StaffMember,
  TournamentRole,
} from "@modules/tournament/tournament-policy";
import {
  TournamentRoundEntity,
  TournamentTradeEntity,
} from "./hosted-tournament.schema";

import { Platform } from "./platforms";
import type { RulesShown, RuleTopic } from "./rules-page";
import { TradeSettings, tradeSettingsOf } from "./trade-settings";

export type SignUpMode = "team" | "sub" | "closed";

const TEAM_SIGN_UP_PHASES: readonly TournamentPhase[] = ["setup", "signups"];

export type FinalOrganizer = {
  sub: string;
  owner: boolean;
};

export class TierRequirement {
  tierId: string;
  required: number;
  max?: number;

  constructor(props: { tierId: string; required: number; max?: number }) {
    this.tierId = props.tierId;
    this.required = props.required;
    this.max = props.max;
  }
}

export class PrizeShare {
  place: number;
  percent: number;

  constructor(props: { place: number; percent: number }) {
    this.place = props.place;
    this.percent = props.percent;
  }
}

export function assertRosterRules(rules: {
  tierIds: ReadonlySet<string> | null;
  draftCount: { min: number; max: number };
  tierRequirements: readonly {
    tierId: string;
    required: number;
    max?: number | null;
  }[];
}): void {
  const { tierIds, draftCount, tierRequirements } = rules;

  if (draftCount.min > draftCount.max)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: `The minimum roster size (${draftCount.min}) is above the maximum (${draftCount.max})`,
    });

  if (tierRequirements.length === 0) return;

  if (!tierIds)
    throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED, {
      operation: "tierRequirements",
    });

  const unknownTier = tierRequirements.find((req) => !tierIds.has(req.tierId));
  if (unknownTier)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: `The tier requirements name tier "${unknownTier.tierId}", which is not on this tier list. Update or clear them in the same save.`,
    });

  const totalRequired = tierRequirements.reduce(
    (sum, req) => sum + req.required,
    0,
  );
  if (totalRequired > draftCount.max)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: `Required picks (${totalRequired}) exceed the maximum roster size (${draftCount.max})`,
    });

  const invertedTier = tierRequirements.find(
    (req) => req.max != null && req.max < req.required,
  );
  if (invertedTier)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: `Tier "${invertedTier.tierId}" allows at most ${invertedTier.max} picks but requires ${invertedTier.required}`,
    });
}

export function assertPrizeSplit(
  shares: readonly { place: number; percent: number }[],
): void {
  if (shares.length === 0) return;

  const places = new Set(shares.map((share) => share.place));
  if (places.size !== shares.length)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: "Each place may appear only once in the prize split",
    });

  const totalPercent = shares.reduce((sum, share) => sum + share.percent, 0);
  if (totalPercent !== 100)
    throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
      reason: `Prize shares total ${totalPercent}%, not 100%`,
    });
}

export class TournamentRule {
  title: string;
  body: string;
  topic?: RuleTopic;

  constructor(props: { title: string; body: string; topic?: RuleTopic }) {
    this.title = props.title;
    this.body = props.body;
    if (props.topic) this.topic = props.topic;
  }
}

export class TournamentForfeit {
  gameDiff: number;
  pokemonDiff: number;

  constructor(props: { gameDiff: number; pokemonDiff: number }) {
    this.gameDiff = props.gameDiff;
    this.pokemonDiff = props.pokemonDiff;
  }
}

export class TournamentDiscordSettings {
  guildId?: string;
  guildName?: string;
  linkedAt?: Date;
  coachRoleId?: string;
  signUpChannelId?: string;
  resultsChannelId?: string;
  tradesChannelId?: string;
  roundsChannelId?: string;
  autoGrantCoachRole?: boolean;

  constructor(props: {
    guildId?: string;
    guildName?: string;
    linkedAt?: Date;
    coachRoleId?: string;
    signUpChannelId?: string;
    resultsChannelId?: string;
    tradesChannelId?: string;
    roundsChannelId?: string;
    autoGrantCoachRole?: boolean;
  }) {
    this.guildId = props.guildId;
    this.guildName = props.guildName;
    this.linkedAt = props.linkedAt;
    this.coachRoleId = props.coachRoleId;
    this.signUpChannelId = props.signUpChannelId;
    this.resultsChannelId = props.resultsChannelId;
    this.tradesChannelId = props.tradesChannelId;
    this.roundsChannelId = props.roundsChannelId;
    this.autoGrantCoachRole = props.autoGrantCoachRole;
  }
}

export class TournamentAdSettings {
  skillLevelRange?: { from: string; to: string };
  prizeValue?: "0" | "1" | "2" | "3" | "4";

  constructor(props: {
    skillLevelRange?: { from: string; to: string };
    prizeValue?: "0" | "1" | "2" | "3" | "4";
  }) {
    this.skillLevelRange = props.skillLevelRange;
    this.prizeValue = props.prizeValue;
  }
}

export type AutoStart = {
  drafts: boolean;
  rounds: boolean;
  roundsEarly: boolean;
};

export class TournamentMatchSettings {
  chat: boolean;
  coachReporting: boolean;
  opponentApproval: boolean;
  requireReplays: boolean;

  constructor(props: {
    chat?: boolean;
    coachReporting?: boolean;
    opponentApproval?: boolean;
    requireReplays?: boolean;
  }) {
    this.chat = props.chat !== false;
    this.coachReporting = props.coachReporting !== false;
    this.opponentApproval = props.opponentApproval === true;
    this.requireReplays = props.requireReplays === true;
  }
}

export class HostedTournament {
  id: string;
  name: string;
  slug: string;
  description?: string;
  signUpDeadline: Date;
  draftStart?: Date;
  draftEnd?: Date;
  seasonStart?: Date;
  seasonEnd?: Date;
  owner: string;
  leagueId: string;
  leagueSlug: string;
  leagueName: string;
  leagueLogo?: string;
  phase: TournamentPhase;
  completedAt?: Date;
  staff: StaffMember[];
  finalOrganizers?: FinalOrganizer[];
  tierListId: string;
  tierListVersion?: number;
  rules: TournamentRule[];
  rulesShown: RulesShown;
  logo?: string;
  discord?: string;
  platforms: Platform[];
  discordSettings?: TournamentDiscordSettings;
  stages: StageDocument[];
  rounds: TournamentRoundEntity[];
  currentRoundIndex: number;
  liveRoundSet?: LiveRoundSet;
  trades: TournamentTradeEntity[];
  tradesVersion: number;
  forfeit: TournamentForfeit;
  diffMode: "pokemon" | "game";
  standingsRules?: StoredStandingsRules;
  format: Format | null;
  ruleset: Ruleset | null;
  draftCount: DraftCount;
  pointTotal?: number;
  enforceBudget: boolean;
  enforceTierLimits: boolean;
  maxTeams?: number;
  signUpQuestions: SignUpQuestionEntity[];
  signUpAccess: SignUpAccessMode;
  visibility: TournamentVisibility;
  advertised: boolean;
  viewers: string[];
  requireDiscord: boolean;
  signUpToken?: string;
  tradePointLimit?: number;
  tierRequirements: TierRequirement[];
  prizeSplit: PrizeShare[];
  adSettings?: TournamentAdSettings;
  matchSettings?: TournamentMatchSettings;
  tradeSettings: TradeSettings;
  autoStart: AutoStart;
  draftClock: DraftClockRules;
  poolRules?: PoolRules;

  constructor(props: {
    id: string;
    name: string;
    slug: string;
    description?: string;
    signUpDeadline: Date;
    draftStart?: Date;
    draftEnd?: Date;
    seasonStart?: Date;
    seasonEnd?: Date;
    owner: string;
    leagueId: string;
    leagueSlug: string;
    leagueName: string;
    leagueLogo?: string;
    phase?: TournamentPhase;
    completedAt?: Date;
    staff?: StaffMember[];
    finalOrganizers?: FinalOrganizer[];
    tierListId: string;
    tierListVersion?: number;
    rules: TournamentRule[];
    rulesShown?: RulesShown;
    logo?: string;
    discord?: string;
    platforms?: readonly Platform[];
    discordSettings?: TournamentDiscordSettings;
    stages: StageDocument[];
    rounds?: TournamentRoundEntity[];
    currentRoundIndex?: number;
    liveRoundSet?: LiveRoundSet;
    trades?: TournamentTradeEntity[];
    tradesVersion?: number;
    forfeit: TournamentForfeit;
    diffMode: "pokemon" | "game";
    standingsRules?: StoredStandingsRules;
    format?: string | null;
    ruleset?: string | null;
    draftCount: DraftCount;
    pointTotal?: number;
    enforceBudget?: boolean;
    enforceTierLimits?: boolean;
    maxTeams?: number;
    signUpQuestions?: SignUpQuestionEntity[];
    signUpAccess?: SignUpAccessMode;
    visibility?: TournamentVisibility;
    advertised?: boolean;
    viewers?: string[];
    requireDiscord?: boolean;
    signUpToken?: string;
    tradePointLimit?: number;
    tierRequirements: TierRequirement[];
    prizeSplit?: PrizeShare[];
    adSettings?: TournamentAdSettings;
    matchSettings?: TournamentMatchSettings;
    tradeSettings?: Partial<TradeSettings>;
    autoStart?: Partial<AutoStart>;
    draftClock?: Partial<DraftClockRules>;
    poolRules?: PoolRules;
  }) {
    this.id = props.id;
    this.name = props.name;
    this.slug = props.slug;
    this.description = props.description;
    this.signUpDeadline = props.signUpDeadline;
    this.draftStart = props.draftStart;
    this.draftEnd = props.draftEnd;
    this.seasonStart = props.seasonStart;
    this.seasonEnd = props.seasonEnd;
    this.owner = props.owner;
    this.leagueId = props.leagueId;
    this.leagueSlug = props.leagueSlug;
    this.leagueName = props.leagueName;
    this.leagueLogo = props.leagueLogo;
    this.phase = props.phase ?? (props.completedAt ? "completed" : "setup");
    this.completedAt = props.completedAt;
    this.staff = props.staff ?? [];
    this.finalOrganizers = props.finalOrganizers;
    this.tierListId = props.tierListId;
    this.tierListVersion = props.tierListVersion;
    this.rules = props.rules;
    this.rulesShown = props.rulesShown ?? {};
    this.logo = props.logo;
    this.discord = props.discord;
    this.platforms = [...(props.platforms ?? [])];
    this.discordSettings = props.discordSettings;
    this.stages = props.stages;
    this.rounds = props.rounds ?? [];
    this.currentRoundIndex = props.currentRoundIndex ?? -1;
    this.liveRoundSet = props.liveRoundSet;
    this.trades = props.trades ?? [];
    this.tradesVersion = props.tradesVersion ?? 0;
    this.forfeit = props.forfeit;
    this.diffMode = props.diffMode;
    this.standingsRules = props.standingsRules;
    this.format = props.format ? getFormat(props.format) : null;
    this.ruleset = props.ruleset ? getRuleset(props.ruleset) : null;
    this.draftCount = props.draftCount;
    this.pointTotal = props.pointTotal;
    this.enforceBudget = props.enforceBudget !== false;
    this.enforceTierLimits = props.enforceTierLimits !== false;
    this.maxTeams = props.maxTeams;
    this.signUpQuestions = props.signUpQuestions ?? [];
    this.signUpAccess = props.signUpAccess ?? "open";
    this.visibility = props.visibility ?? "public";
    this.advertised = props.advertised === true;
    this.viewers = props.viewers ?? [];
    this.requireDiscord = props.requireDiscord === true;
    this.signUpToken = props.signUpToken;
    this.tradePointLimit = props.tradePointLimit;
    this.tierRequirements = props.tierRequirements;
    this.prizeSplit = props.prizeSplit ?? [];
    this.adSettings = props.adSettings;
    this.matchSettings = props.matchSettings;
    this.tradeSettings = tradeSettingsOf(props.tradeSettings);
    this.autoStart = {
      drafts: props.autoStart?.drafts === true,
      rounds: props.autoStart?.rounds === true,
      roundsEarly: props.autoStart?.roundsEarly === true,
    };
    this.draftClock = draftClockRules(props.draftClock);
    this.poolRules = props.poolRules;
  }

  get hasTierList(): boolean {
    return this.tierListId !== "";
  }

  get completed(): boolean {
    return !!this.completedAt;
  }

  signUpMode(now = Date.now(), invited = false): SignUpMode {
    if (this.completedAt || this.phase === "completed") return "closed";
    if (this.signUpAccess === "closed") return "closed";
    const deadline = this.signUpDeadline?.getTime();
    const teamsClosed =
      !TEAM_SIGN_UP_PHASES.includes(this.phase) ||
      (deadline !== undefined && now > deadline && !invited);
    return teamsClosed ? "sub" : "team";
  }

  publicSignUpsOpen(now = Date.now()): boolean {
    return (
      this.signUpAccess === "open" &&
      !!this.signUpDeadline &&
      this.signUpMode(now) === "team"
    );
  }

  publicSubSignUpsOpen(now = Date.now()): boolean {
    return this.signUpAccess === "open" && this.signUpMode(now) === "sub";
  }

  effectiveStandingsRules() {
    return resolveStandingsRules(this);
  }

  requireTierList(operation: string): void {
    if (!this.hasTierList) {
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED, {
        tournamentSlug: this.slug,
        operation,
      });
    }
  }

  requireRuleset(operation: string): Ruleset {
    this.requireTierList(operation);
    if (!this.ruleset) {
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED, {
        tournamentSlug: this.slug,
        operation,
      });
    }
    return this.ruleset;
  }

  requireFormat(operation: string): Format {
    this.requireTierList(operation);
    if (!this.format) {
      throw new PDZError(ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED, {
        tournamentSlug: this.slug,
        operation,
      });
    }
    return this.format;
  }

  getRoles(sub: string | undefined): TournamentRole[] {
    return rolesOf(this, sub);
  }

  organizersNow(): FinalOrganizer[] {
    return [
      { sub: this.owner, owner: true },
      ...this.staff
        .filter((member) => member.sub !== this.owner)
        .map((member) => ({ sub: member.sub, owner: false })),
    ];
  }

  getPlayoffsStage(): StageDocument | undefined {
    const bracketStages = this.stages.filter((stage) =>
      stage.type.endsWith("-elimination"),
    );
    if (bracketStages.length === 0) return undefined;
    return bracketStages.reduce((highest, stage) =>
      stage.order > highest.order ? stage : highest,
    );
  }
}
