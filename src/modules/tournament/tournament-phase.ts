import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { assertCan, TournamentAction, TournamentStaff } from "./tournament-policy";

export const TOURNAMENT_PHASES = [
  "setup",
  "signups",
  "roster-locked",
  "drafting",
  "matches",
  "completed",
] as const;

export type TournamentPhase = (typeof TOURNAMENT_PHASES)[number];

export const PHASE_LABELS: Record<TournamentPhase, string> = {
  setup: "Setup",
  signups: "Sign-Ups",
  "roster-locked": "Roster Locked",
  drafting: "Drafting",
  matches: "Matches",
  completed: "Completed",
};

export type PoolStatus = "PRE_DRAFT" | "IN_PROGRESS" | "PAUSED" | "COMPLETED";

export function isTournamentPhase(value: unknown): value is TournamentPhase {
  return (TOURNAMENT_PHASES as readonly unknown[]).includes(value);
}

export function phaseRank(phase: TournamentPhase): number {
  return TOURNAMENT_PHASES.indexOf(phase);
}

export function phasesBefore(phase: TournamentPhase): TournamentPhase[] {
  return TOURNAMENT_PHASES.slice(0, phaseRank(phase));
}

export function laterPhase(
  a: TournamentPhase,
  b: TournamentPhase,
): TournamentPhase {
  return phaseRank(a) >= phaseRank(b) ? a : b;
}

export function phaseForPools(
  statuses: readonly PoolStatus[],
): TournamentPhase | null {
  if (statuses.length && statuses.every((status) => status === "COMPLETED"))
    return "matches";
  if (statuses.some((status) => status !== "PRE_DRAFT")) return "drafting";
  return null;
}

export type PhaseFacts = {
  completed: boolean;
  poolStatuses: readonly PoolStatus[];
  signUpsOpen: boolean;
  applications: number;
};

export function inferPhase(facts: PhaseFacts): TournamentPhase {
  if (facts.completed) return "completed";
  const fromPools = phaseForPools(facts.poolStatuses);
  if (fromPools) return fromPools;
  if (facts.signUpsOpen || facts.applications > 0) return "signups";
  return "setup";
}

export const PHASE_TRANSITIONS = [
  "open-signups",
  "return-to-setup",
  "lock-roster",
  "unlock-roster",
  "complete",
] as const;

export type PhaseTransition = (typeof PHASE_TRANSITIONS)[number];

export const TRANSITION_TARGET: Record<PhaseTransition, TournamentPhase> = {
  "open-signups": "signups",
  "return-to-setup": "setup",
  "lock-roster": "roster-locked",
  "unlock-roster": "signups",
  complete: "completed",
};

const ALL = TOURNAMENT_PHASES;
const OPEN = TOURNAMENT_PHASES.filter((phase) => phase !== "completed");

export const POOL_STATES = ["forming", "drafting", "done", "playing"] as const;

export type PoolState = (typeof POOL_STATES)[number];

const POOL_STATE_PHRASES: Record<PoolState, string> = {
  forming: "hasn't started drafting",
  drafting: "is still drafting",
  done: "is done drafting",
  playing: "already has results",
};

export type PhasedPool = {
  name: string;
  status: PoolStatus;
  playingAt?: Date | null;
};

export function poolStateOf(pool: PhasedPool): PoolState {
  if (pool.status === "PRE_DRAFT") return "forming";
  if (pool.status !== "COMPLETED") return "drafting";
  return pool.playingAt ? "playing" : "done";
}

type PhaseRule = {
  phases: readonly TournamentPhase[];
  role?: TournamentAction;
  pools?: readonly PoolState[];
};

export const PHASE_RULES = {
  "open-signups": { phases: ["setup"], role: "manageParticipants" },
  "return-to-setup": { phases: ["signups"], role: "manageParticipants" },
  "lock-roster": { phases: ["signups"], role: "manageParticipants" },
  "unlock-roster": { phases: ["roster-locked"], role: "manageParticipants" },
  complete: { phases: ["matches"], role: "manageSettings" },
  "edit-rules": {
    phases: ["setup", "signups", "roster-locked"],
    role: "manageSettings",
  },
  "edit-cosmetics": { phases: OPEN, role: "manageSettings" },
  "submit-application": {
    phases: ["signups", "roster-locked", "drafting", "matches"],
  },
  "withdraw-application": {
    phases: ["signups", "roster-locked", "drafting", "matches"],
  },
  "leave-tournament": {
    phases: ["signups", "roster-locked", "drafting", "matches"],
  },
  "decide-application": {
    phases: ["signups", "roster-locked", "drafting", "matches"],
    role: "manageParticipants",
  },
  "seat-team": { phases: ["setup", "signups"], role: "manageParticipants" },
  "manage-pools": { phases: ["setup", "signups"], role: "manageDrafts" },
  "drop-team": {
    phases: ["signups", "roster-locked", "drafting", "matches"],
    role: "manageParticipants",
  },
  "pool-settings": {
    phases: ["setup", "signups", "roster-locked", "drafting"],
    role: "manageDrafts",
  },
  "draft-order": {
    phases: ["setup", "signups", "roster-locked", "drafting"],
    role: "manageDrafts",
    pools: ["forming"],
  },
  "draw-order": {
    phases: ["roster-locked", "drafting"],
    role: "manageDrafts",
    pools: ["forming"],
  },
  "start-pool": { phases: ["roster-locked", "drafting"], role: "manageDrafts" },
  "draft-picks": { phases: ["drafting", "matches"], pools: ["drafting"] },
  "makeup-picks": { phases: ["drafting", "matches"], pools: ["done", "playing"] },
  "manage-schedule": {
    phases: ["roster-locked", "drafting", "matches"],
    role: "manageSchedule",
  },
  "play-matchups": {
    phases: ["drafting", "matches"],
    pools: ["done", "playing"],
  },
  trades: { phases: ["drafting", "matches"], pools: ["done", "playing"] },
  "post-chat": { phases: OPEN },
  "read-chat": { phases: ALL },
  "delete-tournament": {
    phases: ["setup", "signups", "roster-locked"],
    pools: ["forming"],
  },
} as const satisfies Record<string, PhaseRule>;

export type PhaseAction = keyof typeof PHASE_RULES;

export type PoolAction = {
  [K in PhaseAction]: (typeof PHASE_RULES)[K] extends { pools: unknown } ? K : never;
}[PhaseAction];

export type TournamentWideAction = Exclude<PhaseAction, PoolAction>;

export type PhasedTournament = TournamentStaff & { phase: TournamentPhase };

export function phaseAllows(
  tournament: { phase: TournamentPhase },
  action: PhaseAction,
): boolean {
  const rule: PhaseRule = PHASE_RULES[action];
  return rule.phases.includes(tournament.phase);
}

export function assertPhase(
  tournament: { phase: TournamentPhase },
  action: PhaseAction,
): void {
  if (phaseAllows(tournament, action)) return;
  const rule: PhaseRule = PHASE_RULES[action];
  throw new PDZError(ErrorCodes.TOURNAMENT.WRONG_PHASE, {
    action,
    phase: tournament.phase,
    reason: `Not while the tournament is in ${PHASE_LABELS[tournament.phase]}. Allowed in ${rule.phases
      .map((phase) => PHASE_LABELS[phase])
      .join(", ")}.`,
  });
}

export function poolsAllow(
  pools: readonly PhasedPool[],
  action: PoolAction,
): PhasedPool | null {
  const rule: PhaseRule = PHASE_RULES[action];
  return (
    pools.find((pool) => !rule.pools?.includes(poolStateOf(pool))) ?? null
  );
}

export function assertPools(
  pools: readonly PhasedPool[],
  action: PoolAction,
): void {
  const blocking = poolsAllow(pools, action);
  if (!blocking) return;
  const state = poolStateOf(blocking);
  throw new PDZError(ErrorCodes.TOURNAMENT.WRONG_PHASE, {
    action,
    pool: blocking.name,
    poolState: state,
    reason: `${blocking.name} ${POOL_STATE_PHRASES[state]}.`,
  });
}

export function assertWhen(
  tournament: { phase: TournamentPhase },
  action: TournamentWideAction,
): void;
export function assertWhen(
  tournament: { phase: TournamentPhase },
  action: PoolAction,
  pools: readonly PhasedPool[],
): void;
export function assertWhen(
  tournament: { phase: TournamentPhase },
  action: PhaseAction,
  pools?: readonly PhasedPool[],
): void {
  assertPhase(tournament, action);
  if (pools) assertPools(pools, action as PoolAction);
}

export function assertAllowed(
  tournament: PhasedTournament,
  sub: string | undefined,
  action: TournamentWideAction,
): void;
export function assertAllowed(
  tournament: PhasedTournament,
  sub: string | undefined,
  action: PoolAction,
  pools: readonly PhasedPool[],
): void;
export function assertAllowed(
  tournament: PhasedTournament,
  sub: string | undefined,
  action: PhaseAction,
  pools?: readonly PhasedPool[],
): void {
  const rule: PhaseRule = PHASE_RULES[action];
  if (rule.role) assertCan(tournament, sub, rule.role);
  assertPhase(tournament, action);
  if (pools) assertPools(pools, action as PoolAction);
}
