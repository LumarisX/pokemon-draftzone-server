type WithDeadline = { deadline?: Date | null };
type WithRoundDeadline = { matchDeadline?: Date | null };

export type DeadlineMatchup = WithDeadline & {
  winner?: string | null;
  advances?: string | null;
  report?: unknown;
  side1?: { team?: unknown } | null;
  side2?: { team?: unknown } | null;
};

export function matchDeadline(
  matchup: WithDeadline,
  round?: WithRoundDeadline | null,
): Date | null {
  return matchup.deadline ?? round?.matchDeadline ?? null;
}

export function isLate(
  matchup: DeadlineMatchup,
  round: WithRoundDeadline | null | undefined,
  now = Date.now(),
): boolean {
  if (matchup.winner || matchup.advances || matchup.report) return false;
  if (!matchup.side1?.team || !matchup.side2?.team) return false;
  const deadline = matchDeadline(matchup, round);
  return !!deadline && new Date(deadline).getTime() < now;
}

export function deadlineView(
  matchup: DeadlineMatchup,
  round?: WithRoundDeadline | null,
) {
  return {
    deadline: matchDeadline(matchup, round),
    ownDeadline: !!matchup.deadline,
    late: isLate(matchup, round),
  };
}
