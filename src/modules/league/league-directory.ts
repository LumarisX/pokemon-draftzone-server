import { TournamentApplicationStatus } from "@modules/tournament-application/tournament-application.schema";
import { LeagueRole } from "./league-access";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { SeasonPhase, seasonPhase } from "./my-league-entry";

export type DirectoryStatus =
  | "signups"
  | "drafting"
  | "season"
  | "upcoming"
  | "between";

export type DirectoryTournament = {
  name: string;
  tournamentSlug: string;
  format: string | null;
  ruleset: string | null;
  platforms: string[];
  status: DirectoryStatus;
  signUpDeadline: Date | null;
  draftStart: Date | null;
  teamSlug: string | null;
  applied: boolean;
};

export type DirectoryLeague = {
  name: string;
  leagueSlug: string;
  description: string | null;
  logo: string | null;
  status: DirectoryStatus;
  role: LeagueRole | null;
  tournaments: DirectoryTournament[];
};

export type DirectoryViewer = {
  teams: Map<string, string>;
  applied: Set<string>;
};

const WAITING_APPLICATIONS: TournamentApplicationStatus[] = [
  "pending",
  "waitlisted",
];

export function isAnnounced(phase: TournamentPhase): boolean {
  return phase !== "setup";
}

export function isListed(
  phase: TournamentPhase,
  signUpAccess: string,
  approvedTeams: number,
): boolean {
  return (
    isAnnounced(phase) && (signUpAccess !== "closed" || approvedTeams > 0)
  );
}

export function directoryViewer(
  teams: { tournamentId: { toString(): string }; slug: string }[],
  applications: {
    tournamentId: { toString(): string };
    status: TournamentApplicationStatus;
  }[],
): DirectoryViewer {
  return {
    teams: new Map(
      teams.map((team) => [team.tournamentId.toString(), team.slug]),
    ),
    applied: new Set(
      applications
        .filter((application) =>
          WAITING_APPLICATIONS.includes(application.status),
        )
        .map((application) => application.tournamentId.toString()),
    ),
  };
}

const STATUS_ORDER: DirectoryStatus[] = [
  "signups",
  "drafting",
  "season",
  "upcoming",
  "between",
];

export function directoryStatus(
  phase: TournamentPhase,
  signUpsOpen: boolean,
): DirectoryStatus {
  if (phase === "completed") return "between";
  if (phase === "signups" && signUpsOpen) return "signups";
  return seasonPhase(phase) as Exclude<SeasonPhase, "completed">;
}

export function leagueStatus(tournaments: DirectoryTournament[]): DirectoryStatus {
  return tournaments.reduce<DirectoryStatus>(
    (best, tournament) =>
      STATUS_ORDER.indexOf(tournament.status) < STATUS_ORDER.indexOf(best)
        ? tournament.status
        : best,
    "between",
  );
}

export function orderDirectory(leagues: DirectoryLeague[]): DirectoryLeague[] {
  return [...leagues].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.name.localeCompare(b.name),
  );
}
