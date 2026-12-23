import { phaseAllows } from "@modules/tournament/tournament-phase";
import { PopulatedDraft, PopulatedTournament } from "../draft.repository";
import { newTeamProblem } from "./tier-cost";

export function rosterProblem(tournament: PopulatedTournament): string | null {
  return tournament.draftCount.max ? newTeamProblem(tournament) : null;
}

export function autoStartWait(
  tournament: PopulatedTournament,
  draft: Pick<PopulatedDraft, "teams">,
): string | null {
  if (!phaseAllows(tournament, "start-pool"))
    return "Lock the roster so the draft can start.";
  if (draft.teams.length < 2) return "This pool needs two teams to start.";
  const problem = rosterProblem(tournament);
  return problem
    ? `${problem}. Change the budget or the tier list so the draft can start.`
    : null;
}

export function autoStartView(
  tournament: PopulatedTournament,
  draft: Pick<PopulatedDraft, "teams" | "status" | "draftStart">,
): { at: Date; wait: string | null } | null {
  if (!tournament.autoStart?.drafts) return null;
  if (draft.status !== "PRE_DRAFT" || !draft.draftStart) return null;
  return { at: draft.draftStart, wait: autoStartWait(tournament, draft) };
}
