export const STARTED_POOL_STATUSES = ["IN_PROGRESS", "PAUSED", "COMPLETED"];

export function draftRulesLocked(
  tournament: { completed: boolean },
  poolStatuses: readonly (string | undefined)[],
): boolean {
  if (tournament.completed) return true;
  return poolStatuses.some((status) =>
    STARTED_POOL_STATUSES.includes(status ?? ""),
  );
}
