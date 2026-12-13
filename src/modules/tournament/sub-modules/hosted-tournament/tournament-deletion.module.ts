import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueCoreModule } from "@modules/league/league-core.module";
import { Module } from "@nestjs/common";
import { HostedTournamentCoreModule } from "./hosted-tournament-core.module";
import { TournamentDeletionRepository } from "./tournament-deletion.repository";
import { TournamentDeletionService } from "./tournament-deletion.service";

@Module({
  imports: [HostedTournamentCoreModule, LeagueCoreModule, DraftCoreModule],
  providers: [TournamentDeletionRepository, TournamentDeletionService],
  exports: [TournamentDeletionService],
})
export class TournamentDeletionModule {}
