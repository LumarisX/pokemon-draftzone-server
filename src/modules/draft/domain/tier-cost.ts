import {
  PopulatedDraft,
  PopulatedTeam,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import { TeamPickEntity } from "@modules/team/team.schema";
import { TierList } from "@modules/tier-list/tier-list.domain";
import { getPokemonIdFromDraft, isAlreadyDrafted } from "./pick-order";
import { duplicatesAllowed } from "./pick-visibility";

export type EnforceableTierRequirement = {
  tierId: string;
  required: number;
  max?: number | null;
};

export function enforceableTierRequirements(
  tournament: PopulatedTournament,
): EnforceableTierRequirement[] {
  const tierList = tournament.tierList;
  return (tournament.tierRequirements ?? []).filter((requirement) =>
    Boolean(tierList.getTierById(requirement.tierId)),
  );
}

function enforcedTierRequirements(
  tournament: PopulatedTournament,
): EnforceableTierRequirement[] {
  return tournament.enforceTierLimits === false
    ? []
    : enforceableTierRequirements(tournament);
}

function enforcedBudget(tournament: PopulatedTournament): number | null {
  return tournament.enforceBudget === false
    ? null
    : (tournament.pointTotal ?? null);
}

export function createPokemonTierMap(
  tournament: PopulatedTournament,
): Map<string, string> {
  const tierMap = new Map<string, string>();
  const tierList = tournament.tierList;
  Array.from(tierList.pokemon.entries()).forEach(([pokemonId, data]) => {
    const tierName = tierList.getTierById(data.tierId)?.name;
    if (tierName) tierMap.set(pokemonId, tierName);
  });
  return tierMap;
}

function getBaseTierCost(tierList: TierList, pokemonId: string): number {
  const pokemonData = tierList.pokemon.get(pokemonId);
  if (!pokemonData) {
    return 0;
  }
  return tierList.getTierById(pokemonData.tierId)?.cost || 0;
}

function getAddonCost(
  tierList: TierList,
  pokemonId: string,
  selectedAddons?: string[],
): number {
  if (!selectedAddons?.length) {
    return 0;
  }

  const pokemonData = tierList.pokemon.get(pokemonId);
  const addons = pokemonData?.addons;
  if (!addons?.length) {
    return 0;
  }

  const selectedAddonSet = new Set(selectedAddons);
  return addons
    .filter((addon) => selectedAddonSet.has(addon.name))
    .reduce((total, addon) => total + addon.cost, 0);
}

export function getPickCost(
  tierList: TierList,
  pick: { pokemonId: string; addons?: string[] },
): number {
  const baseCost = getBaseTierCost(tierList, pick.pokemonId);
  if (pick.addons?.length) {
    return baseCost + getAddonCost(tierList, pick.pokemonId, pick.addons);
  }

  return baseCost;
}

export function areAddonsValid(
  tierList: TierList,
  pick: TeamPickEntity,
): boolean {
  if (!pick.addons?.length) {
    return true;
  }

  const pokemonData = tierList.pokemon.get(pick.pokemonId);
  if (!pokemonData?.addons?.length) {
    return false;
  }

  const validAddonNames = new Set(
    pokemonData.addons.map((addon) => addon.name),
  );
  const selectedAddonSet = new Set(pick.addons);

  if (selectedAddonSet.size !== pick.addons.length) {
    return false;
  }

  return pick.addons.every((addonName) => validAddonNames.has(addonName));
}

function sumTeamPoints(tierList: TierList, team: PopulatedTeam): number {
  return team.pickLog.reduce(
    (total, draftPick) =>
      total +
      getPickCost(tierList, {
        pokemonId: getPokemonIdFromDraft(draftPick),
        addons: draftPick.addons,
      }),
    0,
  );
}

export async function getTeamPoints(
  tournament: PopulatedTournament,
  team: PopulatedTeam,
) {
  return sumTeamPoints(tournament.tierList, team);
}

type Candidate = { pokemonId: string; tierId: string; cost: number };

type RosterPick = { pokemonId: string; addons?: string[] };

export type RosterPlan = { feasible: true } | { feasible: false; reason: string };

function takenIds(draft: PopulatedDraft, team: PopulatedTeam): Set<string> {
  if (duplicatesAllowed(draft))
    return new Set(team.pickLog.map(getPokemonIdFromDraft));
  return new Set(
    draft.teams
      .flatMap((other) => other.pickLog.map(getPokemonIdFromDraft))
      .concat(team.pickLog.map(getPokemonIdFromDraft)),
  );
}

function availableCandidates(
  tournament: PopulatedTournament,
  taken: Set<string>,
): Candidate[] {
  const tierList = tournament.tierList;
  const candidates: Candidate[] = [];
  for (const [pokemonId, entry] of tierList.pokemon) {
    if (taken.has(pokemonId) || !tierList.isDraftable(pokemonId)) continue;
    candidates.push({
      pokemonId,
      tierId: entry.tierId as string,
      cost: getPickCost(tierList, { pokemonId }),
    });
  }
  return candidates.sort((a, b) => a.cost - b.cost);
}

function tierName(tournament: PopulatedTournament, tierId: string): string {
  return tournament.tierList.getTierById(tierId)?.name ?? "that tier";
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function planRoster(
  tournament: PopulatedTournament,
  roster: RosterPick[],
  available: Candidate[],
  subject: "pick" | "team" | "new",
): RosterPlan {
  const tierList = tournament.tierList;
  const { min, max } = tournament.draftCount;
  const count = roster.length;
  if (count > max)
    return { feasible: false, reason: "The roster is already full" };

  const points = roster.reduce((sum, pick) => sum + getPickCost(tierList, pick), 0);
  const perTier = new Map<string, number>();
  for (const pick of roster) {
    const tierId = tierList.pokemon.get(pick.pokemonId)?.tierId;
    if (tierId) perTier.set(tierId, (perTier.get(tierId) ?? 0) + 1);
  }

  const requirements = enforcedTierRequirements(tournament);
  const caps = new Map<string, number>();
  for (const requirement of requirements) {
    if (requirement.max == null) continue;
    caps.set(requirement.tierId, requirement.max);
    if ((perTier.get(requirement.tierId) ?? 0) > requirement.max)
      return {
        feasible: false,
        reason: `Only ${requirement.max} ${tierName(tournament, requirement.tierId)} Pokémon ${requirement.max === 1 ? "is" : "are"} allowed`,
      };
  }

  const owed = requirements
    .map((requirement) => ({
      tierId: requirement.tierId,
      need: Math.max(0, requirement.required - (perTier.get(requirement.tierId) ?? 0)),
    }))
    .filter((entry) => entry.need > 0);
  const owedTotal = owed.reduce((sum, entry) => sum + entry.need, 0);
  const toFill = Math.max(min - count, owedTotal);
  if (count + toFill > max)
    return {
      feasible: false,
      reason: "Not enough roster spots are left for the tier requirements",
    };

  const used = new Set<string>();
  const counts = new Map(perTier);
  let added = 0;
  let addedCost = 0;
  const take = (candidate: Candidate) => {
    used.add(candidate.pokemonId);
    counts.set(candidate.tierId, (counts.get(candidate.tierId) ?? 0) + 1);
    added += 1;
    addedCost += candidate.cost;
  };

  for (const { tierId, need } of owed) {
    const inTier = available.filter((candidate) => candidate.tierId === tierId);
    if (inTier.length < need)
      return {
        feasible: false,
        reason: `Not enough ${tierName(tournament, tierId)} Pokémon are left for the tier requirement`,
      };
    inTier.slice(0, need).forEach(take);
  }

  let stillNeeded = toFill - owedTotal;
  for (const candidate of available) {
    if (used.has(candidate.pokemonId)) continue;
    if (count + added >= max) break;
    if (stillNeeded <= 0 && candidate.cost >= 0) break;
    const cap = caps.get(candidate.tierId);
    if (cap !== undefined && (counts.get(candidate.tierId) ?? 0) >= cap) continue;
    take(candidate);
    stillNeeded -= 1;
  }
  if (stillNeeded > 0)
    return { feasible: false, reason: "Not enough Pokémon are left to fill the roster" };

  const total = enforcedBudget(tournament);
  if (total !== null && points + addedCost > total) {
    if (!added)
      return {
        feasible: false,
        reason:
          subject === "pick"
            ? `That would put the team over its ${total} points`
            : `The team is over its ${total} points`,
      };
    if (subject === "new")
      return {
        feasible: false,
        reason: `A new team has ${plural(total, "point")}, but the cheapest legal roster costs ${addedCost}`,
      };
    const left = total - points;
    const lead = subject === "pick" ? "That leaves" : "The team has";
    return {
      feasible: false,
      reason: `${lead} ${plural(left, "point")} for ${plural(added, "more pick")}, but the cheapest ${added} left cost ${addedCost}`,
    };
  }
  return { feasible: true };
}

function rosterOf(team: PopulatedTeam): RosterPick[] {
  return team.pickLog.map((pick) => ({
    pokemonId: getPokemonIdFromDraft(pick),
    addons: pick.addons,
  }));
}

export function planAfterPick(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
  pick: RosterPick,
): RosterPlan {
  const taken = takenIds(draft, team);
  taken.add(pick.pokemonId);
  return planRoster(
    tournament,
    [...rosterOf(team), pick],
    availableCandidates(tournament, taken),
    "pick",
  );
}

export function newTeamProblem(tournament: PopulatedTournament): string | null {
  const plan = planRoster(
    tournament,
    [],
    availableCandidates(tournament, new Set()),
    "new",
  );
  return plan.feasible ? null : plan.reason;
}

function countPicksByTier(
  tournament: PopulatedTournament,
  team: PopulatedTeam,
): Map<string, number> {
  const tierList = tournament.tierList;
  const counts = new Map<string, number>();
  for (const draftPick of team.pickLog) {
    const pokemonId = getPokemonIdFromDraft(draftPick);
    const tierId = tierList.pokemon.get(pokemonId)?.tierId;
    if (!tierId) continue;
    counts.set(tierId, (counts.get(tierId) ?? 0) + 1);
  }
  return counts;
}

export async function canBeDrafted(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
  pick: TeamPickEntity,
): Promise<boolean> {
  if (!pick.pokemonId || pick.pokemonId.trim() === "") return false;

  const tierList = tournament.tierList;
  if (!tierList.isDraftable(pick.pokemonId)) return false;
  if (!areAddonsValid(tierList, pick)) {
    return false;
  }

  return (
    !takenReason(draft, team, pick.pokemonId) &&
    planAfterPick(tournament, draft, team, pick).feasible
  );
}

function takenReason(
  draft: PopulatedDraft,
  team: PopulatedTeam,
  pokemonId: string,
): string | null {
  if (team.pickLog.some((pick) => getPokemonIdFromDraft(pick) === pokemonId))
    return "This team has already drafted this Pokemon";
  if (!duplicatesAllowed(draft) && isAlreadyDrafted(draft, pokemonId))
    return "Pokemon has already been drafted by another team";
  return null;
}

export type DraftEligibilityOptions = {
  ignoreLimits?: boolean;
};

export async function canBeDraftedWithReason(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
  pick: TeamPickEntity,
  options: DraftEligibilityOptions = {},
): Promise<{ canDraft: boolean; reason?: string }> {
  if (!pick.pokemonId || pick.pokemonId.trim() === "") {
    return { canDraft: false, reason: "Invalid Pokemon ID" };
  }

  const tierList = tournament.tierList;
  if (!tierList.pokemon.has(pick.pokemonId)) {
    return { canDraft: false, reason: "Pokemon is not on this tier list" };
  }

  if (!tierList.isDraftable(pick.pokemonId)) {
    return {
      canDraft: false,
      reason: tierList.pokemon.get(pick.pokemonId)?.banned
        ? "This Pokemon is banned"
        : "This Pokemon is not in a tier",
    };
  }

  if (!areAddonsValid(tierList, pick)) {
    return {
      canDraft: false,
      reason: "Invalid addon selection for this Pokemon",
    };
  }

  const taken = takenReason(draft, team, pick.pokemonId);
  if (taken) return { canDraft: false, reason: taken };

  if (options.ignoreLimits) return { canDraft: true };

  const plan = planAfterPick(tournament, draft, team, pick);
  return plan.feasible ? { canDraft: true } : { canDraft: false, reason: plan.reason };
}

export function isActiveTeam(team: PopulatedTeam): boolean {
  return !team.status || team.status === "approved";
}

export function canStillPick(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
): boolean {
  if (!isActiveTeam(team)) return false;
  if (team.pickLog.length >= tournament.draftCount.max) return false;

  const roster = rosterOf(team);
  const taken = takenIds(draft, team);
  const available = availableCandidates(tournament, taken);
  const cheapestPerTier = new Map<string, Candidate>();
  for (const candidate of available)
    if (!cheapestPerTier.has(candidate.tierId))
      cheapestPerTier.set(candidate.tierId, candidate);

  for (const candidate of cheapestPerTier.values()) {
    const rest = available.filter((other) => other !== candidate);
    const plan = planRoster(
      tournament,
      [...roster, { pokemonId: candidate.pokemonId }],
      rest,
      "pick",
    );
    if (plan.feasible) return true;
  }
  return false;
}

export type TeamDraftState =
  | { state: "picking" }
  | { state: "done" }
  | { state: "stuck"; reason: string };

export function teamDraftState(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
): TeamDraftState {
  if (!isActiveTeam(team)) return { state: "done" };
  if (team.pickLog.length >= tournament.draftCount.max) return { state: "done" };
  if (canStillPick(tournament, draft, team)) return { state: "picking" };
  const plan = planRoster(
    tournament,
    rosterOf(team),
    availableCandidates(tournament, takenIds(draft, team)),
    "team",
  );
  return plan.feasible ? { state: "done" } : { state: "stuck", reason: plan.reason };
}

export function isTeamDoneDrafting(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
): boolean {
  return teamDraftState(tournament, draft, team).state === "done";
}

export function stuckTeams(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
): { team: PopulatedTeam; reason: string }[] {
  if (!tournament.draftCount.max) return [];
  return draft.teams.flatMap((team) => {
    const status = teamDraftState(tournament, draft, team);
    return status.state === "stuck" ? [{ team, reason: status.reason }] : [];
  });
}

export async function isTeamRosterValid(
  tournament: PopulatedTournament,
  team: PopulatedTeam,
): Promise<boolean> {
  const pickCount = team.pickLog.length;
  if (pickCount < tournament.draftCount.min) return false;
  if (pickCount > tournament.draftCount.max) return false;

  const budget = enforcedBudget(tournament);
  if (budget !== null) {
    const teamPoints = await getTeamPoints(tournament, team);
    if (teamPoints > budget) return false;
  }

  const requirements = enforcedTierRequirements(tournament);
  if (requirements.length) {
    const picksByTier = countPicksByTier(tournament, team);
    const meetsAll = requirements.every(
      (req) => (picksByTier.get(req.tierId) ?? 0) >= req.required,
    );
    if (!meetsAll) return false;
  }

  return true;
}

export function isDraftComplete(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
): boolean {
  if (!tournament.draftCount.max || !draft.teams.length) return false;
  return draft.teams.every((team) => isTeamDoneDrafting(tournament, draft, team));
}

export function owedPicks(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
): { team: PopulatedTeam; count: number }[] {
  if (!draft.sequentialTurns) return [];
  return draft.teams
    .filter((team) => canStillPick(tournament, draft, team))
    .map((team) => ({
      team,
      count: tournament.draftCount.max - team.pickLog.length,
    }));
}

export function makeupPicksOwed(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
  team: PopulatedTeam,
): number {
  if (draft.status !== "COMPLETED" || !draft.sequentialTurns) return 0;
  if (!canStillPick(tournament, draft, team)) return 0;
  return tournament.draftCount.max - team.pickLog.length;
}
