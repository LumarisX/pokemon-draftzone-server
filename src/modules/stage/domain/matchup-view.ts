import { MatchupReportEntity } from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { PopulatedTeam } from "@modules/team/team.repository";
import { ReportReviewer } from "./report-review";
import {
  matchResultsView,
  ScheduleViewOptions,
  toScheduleMatchup,
} from "./schedule-view";
import { PopulatedStageMatchup } from "./standings";

export type MatchupSideKey = "side1" | "side2";

export interface MatchupViewer {
  side: MatchupSideKey | null;
  isOrganizer: boolean;
  chatEnabled: boolean;
  coachReportingEnabled: boolean;
  canChat: boolean;
  canReport: boolean;
  canReview: boolean;
  canApprove: boolean;
  canDispute: boolean;
  canSchedule: boolean;
  opponentApproval: boolean;
  requireReplays: boolean;
}

export interface MatchupDetailOptions extends ScheduleViewOptions {
  stage: { id: string; slug: string; name: string };
  round: { name: string; matchDeadline?: Date } | null;
  viewer: MatchupViewer;
  viewerSeated?: boolean;
  reporterName?: string;
  reviewer: ReportReviewer | null;
}

function contactFor(
  team: PopulatedTeam,
  viewer: MatchupViewer,
  seated: boolean,
) {
  const visible = viewer.isOrganizer || viewer.side !== null || seated;
  return {
    coachId: team.primaryCoach._id.toString(),
    timezone: team.primaryCoach.timezone,
    ...(visible ? { discordName: team.primaryCoach.discordName } : {}),
  };
}

export function disputeView(report: MatchupReportEntity) {
  return report.dispute
    ? { at: report.dispute.at, reason: report.dispute.reason }
    : null;
}

function reportView(
  report: MatchupReportEntity,
  reviewer: ReportReviewer | null,
  reporterName?: string,
) {
  return {
    submittedByName: reporterName ?? "A coach",
    submittedAt: report.submittedAt,
    teamId: report.team?.toString(),
    score: {
      team1: report.side1Score ?? 0,
      team2: report.side2Score ?? 0,
    },
    winner: report.winner,
    forfeit: report.forfeit ?? false,
    notes: report.notes,
    side1Paste: report.side1Paste,
    side2Paste: report.side2Paste,
    reviewer,
    dispute: disputeView(report),
    matches: matchResultsView(report.results ?? []),
  };
}

export function toMatchupDetail(
  matchup: PopulatedStageMatchup & {
    side1: { team: PopulatedTeam };
    side2: { team: PopulatedTeam };
  },
  options: MatchupDetailOptions,
) {
  const base = toScheduleMatchup(matchup, options);
  const { viewer } = options;
  const seated = options.viewerSeated === true;

  return {
    ...base,
    team1: {
      ...base.team1,
      ...contactFor(matchup.side1.team, viewer, seated),
      paste: matchup.side1.paste,
    },
    team2: {
      ...base.team2,
      ...contactFor(matchup.side2.team, viewer, seated),
      paste: matchup.side2.paste,
    },
    label: matchup.label ?? base.label,
    notes: matchup.notes,
    scheduledDate: matchup.scheduledDate,
    forfeit: matchup.forfeit ?? false,
    forfeitReason:
      matchup.forfeit && (viewer.isOrganizer || viewer.side !== null)
        ? matchup.forfeitReason
        : undefined,
    status: matchup.status,
    stage: options.stage,
    round: options.round,
    viewer,
    report:
      matchup.report && (viewer.isOrganizer || viewer.side !== null)
        ? reportView(matchup.report, options.reviewer, options.reporterName)
        : undefined,
  };
}
