import { ArchiveModule } from "@modules/archive/archive.module";
import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueModule } from "@modules/league/league.modules";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { PowerRankingCoreModule } from "@modules/power-ranking/power-ranking-core.module";
import { TeamModule } from "@modules/team/team.module";
import { TournamentApplicationModule } from "@modules/tournament-application/tournament-application.module";
import { ExternalTournamentModule } from "@modules/tournament/sub-modules/external-tournament/external-tournament.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { Module } from "@nestjs/common";
import { LeaguesHomeController } from "./leagues-home.controller";
import { LeaguesHomeService } from "./leagues-home.service";

@Module({
  imports: [
    LeagueModule,
    ExternalTournamentModule,
    ArchiveModule,
    HostedTournamentCoreModule,
    DraftCoreModule,
    TeamModule,
    LeagueMatchupModule,
    TournamentApplicationModule,
    PowerRankingCoreModule,
  ],
  controllers: [LeaguesHomeController],
  providers: [LeaguesHomeService],
})
export class LeaguesHomeModule {}
