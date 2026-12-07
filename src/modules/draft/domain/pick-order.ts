import { PopulatedDraft, PopulatedTeam } from "@modules/draft/draft.repository";
import { PickLogEntity } from "@modules/team/team.schema";
import mongoose from "mongoose";
import { randomInt } from "node:crypto";

export function getPokemonIdFromDraft(pick: PickLogEntity): string {
  return pick.pokemon.id;
}

export function getDocumentId(
  value: mongoose.Types.ObjectId | { _id: mongoose.Types.ObjectId },
): string {
  return value instanceof mongoose.Types.ObjectId
    ? value.toString()
    : value._id.toString();
}

export function isPreDraftStatus(status: string): boolean {
  return status === "PRE_DRAFT";
}

export type RandomIndex = (below: number) => number;

const cryptoIndex: RandomIndex = (below) => randomInt(below);

type OrderState = {
  status: string;
  useRandomSeeding?: boolean;
  orderDrawnAt?: Date | null;
};

export function orderHidden(draft: OrderState): boolean {
  return (
    !!draft.useRandomSeeding &&
    !draft.orderDrawnAt &&
    isPreDraftStatus(draft.status)
  );
}

export function drawTeamOrder(
  teamIds: readonly string[],
  pick: RandomIndex = cryptoIndex,
): string[] {
  const order = [...teamIds];
  for (let i = order.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function seatLateTeams(
  order: readonly string[],
  present: readonly string[],
  pick: RandomIndex = cryptoIndex,
): { order: string[]; seated: { id: string; position: number }[] } {
  const here = new Set(present);
  const next = order.filter((id) => here.has(id));
  const late = present.filter((id) => !next.includes(id));
  for (const id of late) next.splice(pick(next.length + 1), 0, id);
  return {
    order: next,
    seated: late.map((id) => ({ id, position: next.indexOf(id) })),
  };
}

function storedOrder(draft: PopulatedDraft): PopulatedTeam[] {
  if (!draft.teamOrder?.length) return draft.teams;

  const teamsById = new Map(
    draft.teams.map((team) => [getDocumentId(team), team]),
  );
  const ordered = draft.teamOrder
    .map((id) => teamsById.get(id.toString()))
    .filter((team): team is PopulatedTeam => !!team);
  const orderedIds = new Set(ordered.map((team) => getDocumentId(team)));
  const remaining = draft.teams.filter(
    (team) => !orderedIds.has(getDocumentId(team)),
  );

  return [...ordered, ...remaining];
}

function byName(teams: PopulatedTeam[]): PopulatedTeam[] {
  return [...teams].sort((a, b) =>
    (a.teamName ?? "").localeCompare(b.teamName ?? ""),
  );
}

export function getDraftOrder(draft: PopulatedDraft): PopulatedTeam[] {
  if (draft.teams.length <= 1) return draft.teams;
  if (!draft.useRandomSeeding || draft.orderDrawnAt)
    return storedOrder(draft);
  if (isPreDraftStatus(draft.status)) return byName(draft.teams);
  return legacyShuffle(draft);
}

export function legacyShuffle(draft: PopulatedDraft): PopulatedTeam[] {
  let seed = 0;
  const draftId = draft._id.toString();
  for (let i = 0; i < draftId.length; i++) {
    seed = (seed << 5) - seed + draftId.charCodeAt(i);
    seed = seed & seed;
  }
  const seededRandom = (index: number) => {
    const x = Math.sin((seed + index) * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };

  const shuffled = [...draft.teams];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(seededRandom(i) * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled;
}

export function generatePickOrder(
  initialTeamOrder: PopulatedTeam[],
  numberOfRounds: number,
  orderProgression: "snake" | "linear",
): PopulatedTeam[] {
  const pickOrder: PopulatedTeam[] = [];
  for (let r = 0; r < numberOfRounds; r++) {
    let currentRoundOrder = [...initialTeamOrder];
    if (orderProgression === "snake" && r % 2 === 1) {
      currentRoundOrder.reverse();
    }
    pickOrder.push(...currentRoundOrder);
  }
  return pickOrder;
}

export function calculateCanDraft(
  draft: PopulatedDraft,
  pickOrder: PopulatedTeam[],
): string[] {
  const canDraft: string[] = [];
  if (draft.status !== "IN_PROGRESS") return canDraft;

  if (!draft.sequentialTurns) return pickOrder.map((t) => t._id.toString());

  const initialTeamOrder = getDraftOrder(draft);
  if (!initialTeamOrder || initialTeamOrder.length === 0) return canDraft;

  const picksExpected = new Map<string, number>();
  const counterLimit = Math.min(draft.counter, pickOrder.length);
  for (let i = 0; i < counterLimit; i++) {
    const teamId = pickOrder[i]._id.toString();
    picksExpected.set(teamId, (picksExpected.get(teamId) || 0) + 1);
  }

  for (const team of initialTeamOrder) {
    const teamId = team._id.toString();
    const expected = picksExpected.get(teamId) || 0;
    if (team.pickLog.length < expected) canDraft.push(teamId);
  }

  if (draft.counter < pickOrder.length) {
    const currentPickingTeamId = pickOrder[draft.counter]._id.toString();
    if (!canDraft.includes(currentPickingTeamId))
      canDraft.push(currentPickingTeamId);
  }
  return canDraft;
}

export function calculateCanDraftCounts(
  draft: PopulatedDraft,
  pickOrder: PopulatedTeam[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  if (draft.status !== "IN_PROGRESS") return counts;

  if (!draft.sequentialTurns) {
    const roundsPerTeam = new Map<string, number>();
    for (const team of pickOrder) {
      const teamId = team._id.toString();
      roundsPerTeam.set(teamId, (roundsPerTeam.get(teamId) || 0) + 1);
    }
    const seenTeams = new Map<string, PopulatedTeam>();
    for (const team of pickOrder) seenTeams.set(team._id.toString(), team);

    for (const [teamId, totalRounds] of roundsPerTeam) {
      const team = seenTeams.get(teamId)!;
      const deficit = totalRounds - team.pickLog.length;
      if (deficit > 0) counts[teamId] = deficit;
    }
    return counts;
  }

  const initialTeamOrder = getDraftOrder(draft);
  if (!initialTeamOrder || initialTeamOrder.length === 0) return counts;

  const picksExpected = new Map<string, number>();
  const counterLimit = Math.min(draft.counter, pickOrder.length);
  for (let i = 0; i < counterLimit; i++) {
    const teamId = pickOrder[i]._id.toString();
    picksExpected.set(teamId, (picksExpected.get(teamId) || 0) + 1);
  }

  const currentPickingTeamId =
    draft.counter < pickOrder.length
      ? pickOrder[draft.counter]._id.toString()
      : undefined;

  for (const team of initialTeamOrder) {
    const teamId = team._id.toString();
    let expected = picksExpected.get(teamId) || 0;
    if (teamId === currentPickingTeamId) expected += 1;
    const deficit = expected - team.pickLog.length;
    if (deficit > 0) counts[teamId] = deficit;
  }

  return counts;
}

export function turnsRemain(draft: PopulatedDraft, rounds: number): boolean {
  return draft.counter < rounds * draft.teams.length;
}

export function calculateCurrentPick(draft: PopulatedDraft) {
  return {
    round: Math.floor(draft.counter / draft.teams.length),
    position: draft.counter % draft.teams.length,
    skipTime: draft.skipTime,
    turnLength: draft.turnLength,
  };
}

export function getCurrentRound(draft: PopulatedDraft) {
  return Math.floor(draft.counter / draft.teams.length);
}

export function getCurrentPositionInRound(draft: PopulatedDraft) {
  return draft.counter % draft.teams.length;
}

export function getCurrentPickingTeam(
  draft: PopulatedDraft,
  rounds: number,
): PopulatedTeam | null {
  const teams = getDraftOrder(draft);
  if (!teams || teams.length === 0) return null;
  if (!turnsRemain(draft, rounds)) return null;

  const currentRound = getCurrentRound(draft);
  const currentPositionInRound = getCurrentPositionInRound(draft);

  let pickingOrder = [...teams];
  if (draft.orderProgression === "snake" && currentRound % 2 === 1) {
    pickingOrder.reverse();
  }

  if (currentPositionInRound >= pickingOrder.length) {
    return null;
  }

  return pickingOrder[currentPositionInRound];
}

export function picksUntilTurn(
  draft: PopulatedDraft,
  teamId: string,
  rounds: number,
): number | null {
  const teams = getDraftOrder(draft);
  if (!teams.length || !turnsRemain(draft, rounds)) return null;
  const order = generatePickOrder(teams, rounds, draft.orderProgression);
  for (let index = draft.counter; index < order.length; index++) {
    if (getDocumentId(order[index]) === teamId) return index - draft.counter;
  }
  return null;
}

export function getTeamPickSlot(
  draft: PopulatedDraft,
  team: PopulatedTeam,
  pickIndex: number,
): { round: number; position: number } {
  const teams = getDraftOrder(draft);
  const teamId = getDocumentId(team);
  const position = teams.findIndex((t) => getDocumentId(t) === teamId);
  if (position === -1) return { round: pickIndex, position: -1 };

  const reversed =
    draft.orderProgression === "snake" && pickIndex % 2 === 1;
  return {
    round: pickIndex,
    position: reversed ? teams.length - 1 - position : position,
  };
}

export function calculateTeamTimer(
  baseTimerLength: number | undefined,
  skipCount: number,
): number {
  const calculatedTimer = (baseTimerLength ?? 30) / Math.pow(2, skipCount);
  return Math.max(30, calculatedTimer);
}

export async function canTeamDraft(
  draft: PopulatedDraft,
  team: PopulatedTeam,
  rounds: number,
): Promise<boolean> {
  if (draft.status !== "IN_PROGRESS") return false;
  if (team.pickLog.length >= rounds) return false;

  if (!draft.sequentialTurns) return true;
  if (!turnsRemain(draft, rounds)) return true;

  const teams = getDraftOrder(draft);
  const teamsCount = teams.length;
  const currentRound = Math.floor(draft.counter / draft.teams.length);
  const currentPositionInRound = draft.counter % teamsCount;

  let pickingOrder = [...teams];
  if (draft.orderProgression === "snake" && currentRound % 2 === 1) {
    pickingOrder.reverse();
  }
  const teamIndexInPickingOrder = pickingOrder.findIndex((t) =>
    t._id.equals(team._id),
  );
  let pickCount: number;
  if (
    teamIndexInPickingOrder !== -1 &&
    teamIndexInPickingOrder <= currentPositionInRound
  ) {
    pickCount = currentRound + 1;
  } else {
    pickCount = currentRound;
  }
  const teamSize = team.pickLog.length;
  return teamSize < pickCount;
}

export function isAlreadyDrafted(draft: PopulatedDraft, pokemonId: string) {
  return draft.teams.some((t: PopulatedTeam) =>
    t.pickLog.some((p) => getPokemonIdFromDraft(p) === pokemonId),
  );
}

export function cancelSkipTime(draft: PopulatedDraft) {
  if (!draft.skipTime) {
    draft.remainingTime = undefined;
    return;
  }
  const remainingMs = draft.skipTime.getTime() - Date.now();
  draft.remainingTime = Math.max(0, Math.round(remainingMs / 1000));
}
