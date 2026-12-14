import {
  TeamsDroppedEvent,
  TOURNAMENT_EVENTS,
} from "@modules/tournament/sub-modules/hosted-tournament/tournament-events";
import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { DraftEngineService } from "./draft-engine.service";
import { DraftRepository } from "./draft.repository";

@Injectable()
export class DraftDropListener {
  private readonly logger = new Logger(DraftDropListener.name);

  constructor(
    private readonly draftRepo: DraftRepository,
    private readonly draftEngine: DraftEngineService,
  ) {}

  @OnEvent(TOURNAMENT_EVENTS.teamsDropped, { async: true })
  async moveTurnPastDroppedTeams({
    leagueSlug,
    tournamentSlug,
    poolIds,
  }: TeamsDroppedEvent): Promise<void> {
    if (!poolIds.length) return;
    try {
      const tournament = await this.draftRepo.findTournament(
        leagueSlug,
        tournamentSlug,
      );
      for (const poolId of new Set(poolIds)) {
        const draft = await this.draftRepo.findPopulatedById(poolId);
        await this.draftEngine.reconcileTurn(tournament, draft);
      }
    } catch (error) {
      this.logger.warn(
        `Could not move the turn past a dropped team in ${leagueSlug}/${tournamentSlug}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
