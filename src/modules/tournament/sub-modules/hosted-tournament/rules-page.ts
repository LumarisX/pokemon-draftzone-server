import { clockIsOff, DraftClockRules } from "@modules/draft/domain/draft-clock";
import {
  PoolRules,
  rulesOf,
  sharedPoolRules,
} from "@modules/draft/domain/pool-rules";
import type { StandingsRules } from "@modules/stage/domain/scoring";
import type { StageType } from "@modules/stage/stage.schema";
import type { HostedTournament, TournamentRule } from "./hosted-tournament.domain";
import { platformNames } from "./platforms";
import type { TradeApprover } from "./trade-settings";

export const RULE_TOPICS = [
  "format",
  "draft",
  "matches",
  "trades",
  "standings",
  "prizes",
] as const;

export type RuleTopic = (typeof RULE_TOPICS)[number];

export const RULE_TOGGLES = [
  "platforms",
  "overBudget",
  "outsideTiers",
  "skips",
  "pause",
  "hiddenPicks",
  "takeBack",
  "forfeit",
  "tradeApproval",
  "tradeDeadline",
  "prizes",
] as const;

export type RuleToggle = (typeof RULE_TOGGLES)[number];

export type RulesShown = Partial<Record<RuleToggle, boolean>>;

export function rulesShownOf(
  stored: RulesShown | null | undefined,
): RulesShown {
  return Object.fromEntries(
    RULE_TOGGLES.flatMap((key) =>
      typeof stored?.[key] === "boolean" ? [[key, stored[key]]] : [],
    ),
  );
}

const ELIMINATION_STAGES: readonly StageType[] = [
  "single-elimination",
  "double-elimination",
  "triple-elimination",
];

type RoundDeadline = { round: string; closes: Date };

export type RulesFacts = {
  format: string | null;
  ruleset: string | null;
  tierList: string | null;
  platforms: string[];
  draftCount: { min: number; max: number };
  pointTotal: number | null;
  enforceBudget: boolean;
  enforceTierLimits: boolean;
  tiers: { name: string; required: number; max: number | null }[];
  pools: {
    name: string;
    sequentialTurns: boolean;
    orderProgression: PoolRules["orderProgression"];
    timed: boolean;
    turnSeconds: number;
    allowDuplicates: boolean;
    allowRemovals: boolean;
    hiddenPicks: boolean;
  }[];
  clock: DraftClockRules;
  matchDeadline: RoundDeadline | null;
  coachReporting: boolean;
  opponentApproval: boolean;
  requireReplays: boolean;
  forfeit: { gameDiff: number; pokemonDiff: number };
  standings: StandingsRules | null;
  trades: {
    teams: boolean;
    freeAgents: boolean;
    by: TradeApprover;
    limit: number | null;
    deadline: RoundDeadline | null;
  };
  prizeSplit: { place: number; percent: number }[];
};

export type RulesPage = {
  sections: TournamentRule[];
  shown: RulesShown;
  facts: RulesFacts;
};

type PoolSource = Parameters<typeof rulesOf>[0] & { name: string };

type TierListSource = {
  name: string;
  tiers: readonly { id: string; name: string }[];
};

function liveMatchDeadline(
  { rounds, currentRoundIndex, completed }: HostedTournament,
  now: Date,
): RoundDeadline | null {
  const live = completed ? undefined : rounds[currentRoundIndex];
  return live?.matchDeadline && live.matchDeadline > now
    ? { round: live.name, closes: live.matchDeadline }
    : null;
}

function nextTradeDeadline(
  { rounds, completed }: HostedTournament,
  now: Date,
): RoundDeadline | null {
  if (completed) return null;
  const [next] = rounds
    .flatMap(({ name, tradeDeadline }) =>
      tradeDeadline && tradeDeadline > now
        ? [{ round: name, closes: tradeDeadline }]
        : [],
    )
    .sort((a, b) => a.closes.getTime() - b.closes.getTime());
  return next ?? null;
}

export function rulesFacts(
  tournament: HostedTournament,
  pools: readonly PoolSource[],
  tierList: TierListSource | null,
  now = new Date(),
): RulesFacts {
  const tierNames = new Map(tierList?.tiers.map(({ id, name }) => [id, name]));
  const { matchSettings, tradeSettings, draftClock } = tournament;
  const bracketOnly =
    tournament.stages.length > 0 &&
    tournament.stages.every(({ type }) => ELIMINATION_STAGES.includes(type));
  const poolRules = pools.length
    ? pools.map((pool) => ({ name: pool.name, ...rulesOf(pool) }))
    : [{ name: "", ...sharedPoolRules(tournament.poolRules, []) }];

  return {
    format: tournament.format?.name ?? null,
    ruleset: tournament.ruleset?.label ?? null,
    tierList: tierList?.name ?? null,
    platforms: platformNames(tournament.platforms),
    draftCount: {
      min: tournament.draftCount.min,
      max: tournament.draftCount.max,
    },
    pointTotal: tournament.pointTotal || null,
    enforceBudget: tournament.enforceBudget,
    enforceTierLimits: tournament.enforceTierLimits,
    tiers: tournament.tierRequirements.flatMap(({ tierId, required, max }) => {
      const name = tierNames.get(tierId);
      return name === undefined ? [] : [{ name, required, max: max ?? null }];
    }),
    pools: poolRules.map((pool) => ({
      name: pool.name,
      sequentialTurns: pool.sequentialTurns,
      orderProgression: pool.orderProgression,
      timed: pool.sequentialTurns && !clockIsOff(draftClock, pool),
      turnSeconds: pool.timerLength,
      allowDuplicates: pool.allowDuplicates,
      allowRemovals: pool.allowRemovals,
      hiddenPicks: pool.picksVisibleTo === "ownTeam",
    })),
    clock: draftClock,
    matchDeadline: liveMatchDeadline(tournament, now),
    coachReporting: matchSettings?.coachReporting !== false,
    opponentApproval: matchSettings?.opponentApproval === true,
    requireReplays: matchSettings?.requireReplays === true,
    forfeit: {
      gameDiff: tournament.forfeit.gameDiff,
      pokemonDiff: tournament.forfeit.pokemonDiff,
    },
    standings: bracketOnly ? null : tournament.effectiveStandingsRules(),
    trades: {
      teams: tradeSettings.teams,
      freeAgents: tradeSettings.freeAgents,
      by: tradeSettings.approvedBy,
      limit: tournament.tradePointLimit ?? null,
      deadline: nextTradeDeadline(tournament, now),
    },
    prizeSplit: [...tournament.prizeSplit]
      .sort((a, b) => a.place - b.place)
      .map(({ place, percent }) => ({ place, percent })),
  };
}
