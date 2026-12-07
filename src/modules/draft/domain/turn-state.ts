import {
  PopulatedDraft,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import {
  calculateCanDraft,
  calculateCanDraftCounts,
  calculateCurrentPick,
  generatePickOrder,
  getDocumentId,
  getDraftOrder,
} from "./pick-order";
import { canStillPick, owedPicks, stuckTeams } from "./tier-cost";

export function turnState(
  tournament: PopulatedTournament,
  draft: PopulatedDraft,
) {
  const pickOrder = generatePickOrder(
    getDraftOrder(draft),
    tournament.draftCount.max,
    draft.orderProgression,
  );
  const teamsById = new Map(
    draft.teams.map((team) => [getDocumentId(team), team]),
  );
  const able = (teamId: string) => {
    const team = teamsById.get(teamId);
    return !!team && canStillPick(tournament, draft, team);
  };

  const makeup =
    draft.status === "COMPLETED" ? owedPicks(tournament, draft) : [];

  return {
    canDraftTeams:
      draft.status === "COMPLETED"
        ? makeup.map(({ team }) => getDocumentId(team))
        : calculateCanDraft(draft, pickOrder).filter(able),
    canDraftCounts:
      draft.status === "COMPLETED"
        ? Object.fromEntries(
            makeup.map(({ team, count }) => [getDocumentId(team), count]),
          )
        : Object.fromEntries(
            Object.entries(calculateCanDraftCounts(draft, pickOrder)).filter(
              ([teamId]) => able(teamId),
            ),
          ),
    currentPick: calculateCurrentPick(draft),
    stuckTeams:
      draft.status === "PRE_DRAFT"
        ? []
        : stuckTeams(tournament, draft).map(({ team, reason }) => ({
            teamId: getDocumentId(team),
            reason,
          })),
  };
}
