export const STARTED_POOL_STATUSES = ["IN_PROGRESS", "PAUSED", "COMPLETED"];

export type LockTimeline = {
  completed: boolean;
  draftStart?: Date;
  seasonStart?: Date;
  seasonEnd?: Date;
};

export function draftRulesLocked(
  tournament: LockTimeline,
  poolStatuses: readonly (string | undefined)[],
  now = Date.now(),
): boolean {
  if (tournament.completed) return true;
  if (poolStatuses.some((status) => STARTED_POOL_STATUSES.includes(status ?? "")))
    return true;
  return [tournament.draftStart, tournament.seasonStart, tournament.seasonEnd].some(
    (date) => !!date && date.getTime() <= now,
  );
}
