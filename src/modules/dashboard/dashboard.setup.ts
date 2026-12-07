import { TournamentPhase } from "@modules/tournament/tournament-phase";

export type SetupStepId =
  | "tier-list"
  | "open-signups"
  | "pool"
  | "unassigned"
  | "draft-window"
  | "lock-roster"
  | "schedule"
  | "season-start"
  | "complete";

export type SetupStep = { id: SetupStepId; count?: number };

export type SetupInput = {
  phase: TournamentPhase;
  hasTierList: boolean;
  pendingSignUps: number;
  poolCount: number;
  unscheduledPools: number;
  unassignedTeams: number;
  matchupCount: number;
  playedCount: number;
  seasonStart: Date | null;
};

export function setupSteps(input: SetupInput): SetupStep[] {
  const steps: SetupStep[] = [];
  const { phase } = input;

  if (phase === "setup") {
    if (!input.hasTierList) steps.push({ id: "tier-list" });
    steps.push({ id: "open-signups" });
    return steps;
  }

  if (phase === "signups") {
    if (!input.hasTierList) steps.push({ id: "tier-list" });
    if (!input.poolCount) {
      steps.push({ id: "pool" });
      return steps;
    }
    if (input.unassignedTeams)
      steps.push({ id: "unassigned", count: input.unassignedTeams });
    if (input.unscheduledPools)
      steps.push({ id: "draft-window", count: input.unscheduledPools });
    const blocked =
      !input.hasTierList || input.unassignedTeams > 0 || input.pendingSignUps > 0;
    if (!blocked) steps.push({ id: "lock-roster" });
    return steps;
  }

  if (phase === "roster-locked") {
    if (input.unscheduledPools)
      steps.push({ id: "draft-window", count: input.unscheduledPools });
    if (!input.matchupCount) steps.push({ id: "schedule" });
    return steps;
  }

  if (phase === "drafting") {
    if (!input.matchupCount) steps.push({ id: "schedule" });
    if (!input.seasonStart) steps.push({ id: "season-start" });
    return steps;
  }

  const allPlayed =
    input.matchupCount > 0 && input.playedCount >= input.matchupCount;
  if (phase === "matches" && allPlayed) steps.push({ id: "complete" });
  return steps;
}
