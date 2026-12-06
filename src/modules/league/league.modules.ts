import { CoachModule } from "@modules/coach/coach.module";
import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { PowerRankingCoreModule } from "@modules/power-ranking/power-ranking-core.module";
import { TeamModule } from "@modules/team/team.module";
import { ExternalTournamentModule } from "@modules/tournament/sub-modules/external-tournament/external-tournament.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { HostingAccessModule } from "@modules/tournament/sub-modules/hosted-tournament/hosting-access.module";
import { TierListModule } from "@modules/tier-list/tier-list.module";
import { TournamentApplicationModule } from "@modules/tournament-application/tournament-application.module";
import { UploadsModule } from "@modules/upload/upload.module";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { StageCoreModule } from "@modules/stage/stage-core.module";
import { HallOfFameController } from "./hall-of-fame.controller";
import { HallOfFameService } from "./hall-of-fame.service";
import { LeagueService } from "./league.service";
import { MySeasonsService } from "./my-seasons.service";
import { SeasonRanksService } from "./season-ranks.service";
import { LeagueController } from "./league.controller";
import { LeagueCoreModule } from "./league-core.module";
import { LeagueOrganizerController } from "./league-organizer.controller";
import { LeagueOrganizerService } from "./league-organizer.service";
import { LeagueOrganizerInviteRepository } from "./league-organizer-invite.repository";
import {
  LeagueOrganizerInviteEntity,
  LeagueOrganizerInviteSchema,
} from "./league-organizer-invite.schema";

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: LeagueOrganizerInviteEntity.name,
        schema: LeagueOrganizerInviteSchema,
      },
    ]),
    LeagueCoreModule,
    HostedTournamentCoreModule,
    TierListModule,
    CoachModule,
    TeamModule,
    DraftCoreModule,
    LeagueMatchupModule,
    HostingAccessModule,
    UploadsModule,
    StageCoreModule,
    UserModule,
    PowerRankingCoreModule,
    TournamentApplicationModule,
    ExternalTournamentModule,
  ],
  controllers: [
    LeagueController,
    LeagueOrganizerController,
    HallOfFameController,
  ],
  providers: [
    LeagueService,
    MySeasonsService,
    SeasonRanksService,
    LeagueOrganizerService,
    LeagueOrganizerInviteRepository,
    HallOfFameService,
  ],
  exports: [LeagueService, MySeasonsService, LeagueCoreModule],
})
export class LeagueModule {}
