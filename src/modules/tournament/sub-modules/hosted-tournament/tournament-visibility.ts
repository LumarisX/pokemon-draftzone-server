import { TournamentPhase } from "@modules/tournament/tournament-phase";
import {
  SignUpAccessMode,
  TournamentVisibility,
} from "./hosted-tournament.schema";

export type ViewerStanding = {
  organizer: boolean;
  member: boolean;
};

export type ViewVerdict = "allowed" | "hidden" | "private";

export function viewVerdict(
  tournament: { phase: TournamentPhase; visibility: TournamentVisibility },
  viewer: ViewerStanding,
): ViewVerdict {
  if (viewer.organizer) return "allowed";
  if (tournament.phase === "setup") return "hidden";
  if (tournament.visibility === "private" && !viewer.member) return "private";
  return "allowed";
}

export function isAdvertised(tournament: {
  visibility: TournamentVisibility;
  advertised: boolean;
}): boolean {
  return tournament.advertised && tournament.visibility === "public";
}

export function visibilityProblem(settings: {
  visibility: TournamentVisibility;
  signUpAccess: SignUpAccessMode;
  advertising: boolean;
}): string | null {
  if (settings.visibility === "private" && settings.signUpAccess === "open")
    return "A private tournament takes sign-ups by invite only.";
  if (
    settings.advertising &&
    (settings.visibility !== "public" || settings.signUpAccess !== "open")
  )
    return "Only a public tournament with open sign-ups can be advertised.";
  return null;
}
