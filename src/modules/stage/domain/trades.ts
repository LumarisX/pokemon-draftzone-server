import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { getName } from "@modules/data/domain/pokedex";
import { TierList } from "@modules/tier-list/tier-list.domain";
import { Types } from "mongoose";
import { TradeLike } from "./stage-axis";

type TradeSide = TradeLike["side1"];
type Sides = { side1: TradeSide; side2: TradeSide };
type RosterEntry = { id: string; addons?: string[] };

export function sideTeamId(side: TradeSide): string | undefined {
  if (!side.team) return undefined;
  return side.team instanceof Types.ObjectId
    ? side.team.toString()
    : side.team._id.toString();
}

export function isBetweenTeams(trade: Sides): boolean {
  return !!sideTeamId(trade.side1) && !!sideTeamId(trade.side2);
}

export function awaitingTeamId(trade: TradeLike): string | null {
  if (trade.status !== "PENDING" || trade.agreedAt || !isBetweenTeams(trade))
    return null;
  const side2 = sideTeamId(trade.side2)!;
  return trade.proposedBy?.toString() === side2
    ? sideTeamId(trade.side1)!
    : side2;
}

export function spentTradePoints(
  trades: TradeLike[],
  exclude?: TradeLike | null,
): Map<string, number> {
  const spent = new Map<string, number>();
  for (const trade of trades) {
    if (trade.status !== "APPROVED") continue;
    if (exclude && trade === exclude) continue;
    for (const side of [trade.side1, trade.side2]) {
      const teamId = sideTeamId(side);
      if (!teamId) continue;
      spent.set(teamId, (spent.get(teamId) ?? 0) + (side.tradePoints ?? 0));
    }
  }
  return spent;
}

export function assertTradePointsWithinLimit(options: {
  trades: TradeLike[];
  limit: number | null | undefined;
  trade: Sides;
  exclude?: TradeLike | null;
}): void {
  const { limit } = options;
  if (limit === undefined || limit === null) return;

  const spent = spentTradePoints(options.trades, options.exclude);
  for (const side of [options.trade.side1, options.trade.side2]) {
    const teamId = sideTeamId(side);
    if (!teamId) continue;
    const total = (spent.get(teamId) ?? 0) + (side.tradePoints ?? 0);
    if (total > limit)
      throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
        teamId,
        reason: `Team would spend ${total} trade points, over the limit of ${limit}`,
      });
  }
}

export type RosterRules = {
  draftCount: { min: number; max: number };
  pointTotal?: number | null;
  enforceBudget?: boolean;
  enforceTierLimits?: boolean;
  tierRequirements?: readonly {
    tierId: string;
    required: number;
    max?: number | null;
  }[];
};

function rosterCost(roster: readonly RosterEntry[], tierList: TierList) {
  return roster.reduce(
    (total, { id, addons }) =>
      total + (tierList.getPokemonCost(id, addons) ?? 0),
    0,
  );
}

function inTier(
  roster: readonly RosterEntry[],
  tierId: string,
  tierList: TierList,
) {
  return roster.filter(
    ({ id }) => tierList.pokemon.get(id)?.tierId === tierId,
  ).length;
}

export function rosterRuleProblem(options: {
  teamName: string;
  before: readonly RosterEntry[];
  after: readonly RosterEntry[];
  tierList: TierList;
  rules: RosterRules;
}): string | null {
  const { teamName, before, after, tierList, rules } = options;
  const { min, max } = rules.draftCount;

  if (after.length > max && after.length > before.length)
    return `${teamName} would have ${after.length} Pokémon, over the limit of ${max}.`;
  if (after.length < min && after.length < before.length)
    return `${teamName} would have ${after.length} Pokémon, under the minimum of ${min}.`;

  if (rules.enforceBudget !== false && rules.pointTotal != null) {
    const cost = rosterCost(after, tierList);
    if (cost > rules.pointTotal && cost > rosterCost(before, tierList))
      return `${teamName}'s roster would cost ${cost} points, over the budget of ${rules.pointTotal}.`;
  }

  if (rules.enforceTierLimits !== false)
    for (const requirement of rules.tierRequirements ?? []) {
      const tier = tierList.getTierById(requirement.tierId);
      if (!tier) continue;
      const had = inTier(before, requirement.tierId, tierList);
      const has = inTier(after, requirement.tierId, tierList);
      if (requirement.max != null && has > requirement.max && has > had)
        return `${teamName} would have ${has} from ${tier.name}, over the limit of ${requirement.max}.`;
      if (has < requirement.required && has < had)
        return `${teamName} would have ${has} from ${tier.name}, under the ${requirement.required} required.`;
    }

  return null;
}

export function freeAgentProblem(
  pokemonIds: readonly string[],
  taken: ReadonlySet<string>,
  tierList: TierList,
): string | null {
  for (const id of pokemonIds) {
    if (!tierList.isDraftable(id))
      return `${getName(id)} can't be drafted in this tournament.`;
    if (taken.has(id)) return `${getName(id)} is already on a team.`;
  }
  return null;
}
