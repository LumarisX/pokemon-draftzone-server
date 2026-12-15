import { CoachModule } from "@modules/coach/coach.module";
import { DiscordModule } from "@modules/discord/discord.module";
import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueCoreModule } from "@modules/league/league-core.module";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { PowerRankingCoreModule } from "@modules/power-ranking/power-ranking-core.module";
import { StageCoreModule } from "@modules/stage/stage-core.module";
import { TeamModule } from "@modules/team/team.module";
import { TeamDropModule } from "@modules/team-drop/team-drop.module";
import { TierListModule } from "@modules/tier-list/tier-list.module";
import { TournamentApplicationModule } from "@modules/tournament-application/tournament-application.module";
import { TournamentLogCoreModule } from "@modules/tournament-log/tournament-log-core.module";
import { UploadsModule } from "@modules/upload/upload.module";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { HostedTournamentCoreModule } from "./hosted-tournament-core.module";
import { HostingAccessModule } from "./hosting-access.module";
import { HostedTournamentController } from "./hosted-tournament.controller";
import { TeamIdentityModule } from "@modules/team-identity/team-identity.module";
import { HostedTournamentService } from "./hosted-tournament.service";
import { CoachHistoryService } from "./coach-history.service";
import { TeamIdentityLibraryController } from "./team-identity-library.controller";
import { TournamentCreationController } from "./tournament-creation.controller";
import { TournamentCreationService } from "./tournament-creation.service";
import { TournamentDeletionModule } from "./tournament-deletion.module";
import {
  DiscordServerLinkController,
  TournamentDiscordController,
} from "./tournament-discord.controller";
import { TournamentDiscordService } from "./tournament-discord.service";
import { TournamentLifecycleService } from "./tournament-lifecycle.service";
import { TournamentNotificationsService } from "./tournament-notifications.service";
import { TournamentOpenGuard } from "./tournament-open.guard";
import { TournamentAudienceGuard } from "./tournament-audience.guard";

@Module({
  imports: [
    HostedTournamentCoreModule,
    HostingAccessModule,
    LeagueCoreModule,
    TournamentApplicationModule,
    TierListModule,
    TeamModule,
    CoachModule,
    DiscordModule,
    DraftCoreModule,
    StageCoreModule,
    LeagueMatchupModule,
    UploadsModule,
    TournamentLogCoreModule,
    TeamIdentityModule,
    UserModule,
    PowerRankingCoreModule,
    TournamentDeletionModule,
    TeamDropModule,
  ],
  controllers: [
    HostedTournamentController,
    TournamentDiscordController,
    DiscordServerLinkController,
    TournamentCreationController,
    TeamIdentityLibraryController,
  ],
  providers: [
    HostedTournamentService,
    CoachHistoryService,
    TournamentLifecycleService,
    TournamentCreationService,
    TournamentDiscordService,
    TournamentNotificationsService,
    { provide: APP_GUARD, useClass: TournamentOpenGuard },
    { provide: APP_GUARD, useClass: TournamentAudienceGuard },
  ],
  exports: [HostedTournamentCoreModule],
})
export class HostedTournamentModule {}
