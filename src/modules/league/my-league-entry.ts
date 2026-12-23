import { matchDeadline } from "@modules/stage/domain/match-deadline";
import { reportReviewer } from "@modules/stage/domain/report-review";
import { StandingResult } from "@modules/stage/domain/standings";
import { TournamentPhase } from "@modules/tournament/tournament-phase";

export type FormResult = "win" | "loss" | "draw";

export type EntryOpponent = {
  name: string;
  coach: string | null;
  logo: string | null;
  teamSlug: string | null;
};

export type NextMatch = {
  round: string;
  matchupSlug: string;
  when: string | null;
  exactTime: boolean;
  opponent: EntryOpponent | null;
};

export type AwaitingScore = {
  round: string;
  matchupSlug: string;
  when: string | null;
  reported: boolean;
  opponent: EntryOpponent | null;
};

export type ScoreToApprove = {
  round: string;
  matchupSlug: string;
  until: string | null;
  opponent: EntryOpponent | null;
};

export type EntryMatchup = {
  slug: string;
  round?: { equals(other: unknown): boolean } | null;
  winner?: string | null;
  scheduledDate?: Date | null;
  deadline?: Date | null;
  report?: {
    submittedAt?: Date | null;
    team?: { toString(): string } | null;
    dispute?: { at?: Date | null } | null;
  } | null;
  side1: { team?: EntryTeam | null };
  side2: { team?: EntryTeam | null };
};

export type EntryTeam = {
  _id: { toString(): string };
  teamName: string;
  slug: string;
  logo?: string;
  primaryCoach?: { name?: string } | null;
};

export type EntryRound = {
  _id: { toString(): string };
  name: string;
  matchDeadline?: Date | null;
};

export type SeasonPhase = "upcoming" | "drafting" | "season" | "completed";

export function seasonPhase(phase: TournamentPhase): SeasonPhase {
  if (phase === "completed") return "completed";
  if (phase === "matches") return "season";
  if (phase === "drafting") return "drafting";
  return "upcoming";
}

export function teamSeasonPhase(
  phase: TournamentPhase,
  poolStatus: string | undefined,
): SeasonPhase {
  if (phase !== "drafting" || !poolStatus) return seasonPhase(phase);
  if (poolStatus === "COMPLETED") return "season";
  if (poolStatus === "PRE_DRAFT") return "upcoming";
  return "drafting";
}

const FORM_LENGTH = 5;
const SCORING_GRACE_MS = 24 * 60 * 60 * 1000;

export function formFrom(results: StandingResult[]): FormResult[] {
  return results
    .flatMap((result): FormResult[] => {
      if (!result || result.outcome === "t") return [];
      if (result.outcome === "w") return ["win"];
      if (result.outcome === "d") return ["draw"];
      return ["loss"];
    })
    .slice(-FORM_LENGTH);
}

function openFor(matchups: EntryMatchup[], teamId: string) {
  return matchups
    .filter((matchup) => !matchup.winner)
    .flatMap((matchup) => {
      const side = (["side1", "side2"] as const).find(
        (candidate) => matchup[candidate].team?._id.toString() === teamId,
      );
      if (!side) return [];
      const opponent = matchup[side === "side1" ? "side2" : "side1"].team;
      return [{ matchup, opponent: opponent ?? null }];
    });
}

function opponentOf(team: EntryTeam | null): EntryOpponent | null {
  return team
    ? {
        name: team.teamName,
        coach: team.primaryCoach?.name ?? null,
        logo: team.logo ?? null,
        teamSlug: team.slug,
      }
    : null;
}

function roundOf(matchup: EntryMatchup, rounds: EntryRound[]) {
  return rounds.find((round) => matchup.round?.equals(round._id));
}

export function awaitingScoresFor(
  matchups: EntryMatchup[],
  teamId: string,
  rounds: EntryRound[],
  now = Date.now(),
): AwaitingScore[] {
  return openFor(matchups, teamId)
    .flatMap(({ matchup, opponent }) => {
      const round = roundOf(matchup, rounds);
      const when = matchup.scheduledDate ?? matchDeadline(matchup, round);
      if (!when || when.getTime() > now) return [];
      return [
        {
          round: round?.name ?? "Match",
          matchupSlug: matchup.slug,
          when: when.toISOString(),
          reported: !!matchup.report?.submittedAt,
          opponent: opponentOf(opponent),
        },
      ];
    })
    .sort((a, b) => a.when.localeCompare(b.when));
}

export function scoresToApproveFor(
  matchups: EntryMatchup[],
  teamId: string,
  rounds: EntryRound[],
  opponentApproval: boolean,
  now = Date.now(),
): ScoreToApprove[] {
  return openFor(matchups, teamId).flatMap(({ matchup, opponent }) => {
    const round = roundOf(matchup, rounds);
    const reporter = matchup.report?.team?.toString();
    if (
      !reporter ||
      reporter === teamId ||
      reportReviewer(matchup, round, opponentApproval, now) !== "opponent"
    )
      return [];
    return [
      {
        round: round?.name ?? "Match",
        matchupSlug: matchup.slug,
        until: matchDeadline(matchup, round)?.toISOString() ?? null,
        opponent: opponentOf(opponent),
      },
    ];
  });
}

export function nextMatchFor(
  matchups: EntryMatchup[],
  teamId: string,
  rounds: EntryRound[],
  now = Date.now(),
): NextMatch | null {
  const roundIndex = (matchup: EntryMatchup) =>
    rounds.findIndex((round) => matchup.round?.equals(round._id));

  const mine = openFor(matchups, teamId);

  const scheduled = mine
    .filter(
      ({ matchup }) =>
        matchup.scheduledDate &&
        matchup.scheduledDate.getTime() > now - SCORING_GRACE_MS,
    )
    .sort(
      (a, b) =>
        a.matchup.scheduledDate!.getTime() - b.matchup.scheduledDate!.getTime(),
    );
  const pick =
    scheduled[0] ??
    mine
      .filter(({ matchup }) => !matchup.scheduledDate)
      .sort((a, b) => roundIndex(a.matchup) - roundIndex(b.matchup))[0];
  if (!pick) return null;

  const round = rounds[roundIndex(pick.matchup)];
  const when = pick.matchup.scheduledDate ?? matchDeadline(pick.matchup, round);
  return {
    round: round?.name ?? "Next Match",
    matchupSlug: pick.matchup.slug,
    when: when ? when.toISOString() : null,
    exactTime: !!pick.matchup.scheduledDate,
    opponent: opponentOf(pick.opponent),
  };
}
