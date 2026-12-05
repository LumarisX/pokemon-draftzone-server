export type Lifecycle = "setup" | "signups" | "draft" | "season" | "complete";

export type SetupStepId =
  | "tier-list"
  | "open-signups"
  | "pool"
  | "unassigned"
  | "draft-window"
  | "schedule"
  | "season-start"
  | "complete";

export type SetupStep = { id: SetupStepId; count?: number };

export type LifecycleInput = {
  completedAt: Date | null;
  seasonStart: Date | null;
  seasonEnd: Date | null;
  draftStart: Date | null;
  signUpAccess: string;
  anyPoolStarted: boolean;
  applicationCount: number;
};

export function lifecycle(input: LifecycleInput, now = Date.now()): Lifecycle {
  if (input.completedAt) return "complete";
  if (input.seasonEnd && now > input.seasonEnd.getTime()) return "complete";
  if (input.seasonStart && now >= input.seasonStart.getTime()) return "season";
  if (input.anyPoolStarted) return "draft";
  if (input.draftStart && now >= input.draftStart.getTime()) return "draft";
  if (input.signUpAccess !== "closed" || input.applicationCount > 0)
    return "signups";
  return "setup";
}

export type SetupInput = {
  lifecycle: Lifecycle;
  completed: boolean;
  hasTierList: boolean;
  poolCount: number;
  unscheduledPools: number;
  unassignedTeams: number;
  matchupCount: number;
  playedCount: number;
  seasonStart: Date | null;
};

export function setupSteps(input: SetupInput): SetupStep[] {
  const steps: SetupStep[] = [];
  const { lifecycle: phase } = input;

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
    return steps;
  }

  if (phase === "draft") {
    if (!input.matchupCount) steps.push({ id: "schedule" });
    if (!input.seasonStart) steps.push({ id: "season-start" });
    return steps;
  }

  const allPlayed =
    input.matchupCount > 0 && input.playedCount >= input.matchupCount;
  const finished = phase === "complete" || (phase === "season" && allPlayed);
  if (finished && !input.completed) steps.push({ id: "complete" });
  return steps;
}
