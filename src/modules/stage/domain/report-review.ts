import { matchDeadline } from "./match-deadline";

export type ReportReviewer = "opponent" | "organizers";

type Side = "side1" | "side2";

export type ReviewableMatchup = {
  deadline?: Date | null;
  report?: {
    submittedAt?: Date | null;
    dispute?: { at?: Date | null } | null;
  } | null;
};

export type ReportedMatchup = {
  side1: { team?: { _id: { toString(): string } } | null };
  side2: { team?: { _id: { toString(): string } } | null };
  report?: { team?: { toString(): string } | null } | null;
};

export function reportReviewer(
  matchup: ReviewableMatchup,
  round: { matchDeadline?: Date | null } | null | undefined,
  opponentApproval: boolean,
  now = Date.now(),
): ReportReviewer | null {
  const submittedAt = matchup.report?.submittedAt;
  if (!submittedAt) return null;
  if (!opponentApproval || matchup.report?.dispute) return "organizers";
  const deadline = matchDeadline(matchup, round);
  if (!deadline) return "organizers";
  const due = new Date(deadline).getTime();
  return now < due && new Date(submittedAt).getTime() < due
    ? "opponent"
    : "organizers";
}

export function reportingSide(matchup: ReportedMatchup): Side | null {
  const reporter = matchup.report?.team?.toString();
  if (!reporter) return null;
  if (matchup.side1.team?._id.toString() === reporter) return "side1";
  if (matchup.side2.team?._id.toString() === reporter) return "side2";
  return null;
}

export function isReportOpponent(
  matchup: ReportedMatchup,
  viewer: Side | null,
): boolean {
  const reporter = reportingSide(matchup);
  return !!viewer && !!reporter && viewer !== reporter;
}

export function missingReplays(
  results: readonly { replay?: string }[],
): boolean {
  return results.length === 0 || results.some((result) => !result.replay);
}

export function canDisputeReport(report: {
  submittedAt: Date;
  dispute?: { at: Date } | null;
}): boolean {
  return (
    !report.dispute ||
    new Date(report.dispute.at).getTime() <
      new Date(report.submittedAt).getTime()
  );
}
