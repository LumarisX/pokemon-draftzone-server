import { AgendaModule } from "@modules/agenda/agenda.module";
import { CoachModule } from "@modules/coach/coach.module";
import { DiscordModule } from "@modules/discord/discord.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { StageCoreModule } from "@modules/stage/stage-core.module";
import { TeamModule } from "@modules/team/team.module";
import { TournamentLogCoreModule } from "@modules/tournament-log/tournament-log-core.module";
import { UserModule } from "@modules/user/user.module";
import { SiteStatusModule } from "@modules/site-status/site-status.module";
import { forwardRef, Module } from "@nestjs/common";
import { DraftCoreModule } from "./draft-core.module";
import { DraftDropListener } from "./draft-drop.listener";
import { DraftEngineService } from "./draft-engine.service";
import { DraftEventsService } from "./draft-events.service";
import { DraftController } from "./draft.controller";
import { DraftOverviewController } from "./draft-overview.controller";
import { DraftPoolsController } from "./draft-pools.controller";
import { DraftStreamController } from "./draft-stream.controller";
import { DraftStreamService } from "./draft-stream.service";
import { DraftService } from "./draft.service";

@Module({
  imports: [
    DraftCoreModule,
    CoachModule,
    HostedTournamentCoreModule,
    TeamModule,
    StageCoreModule,
    LeagueMatchupModule,
    DiscordModule,
    TournamentLogCoreModule,
    UserModule,
    SiteStatusModule,
    forwardRef(() => AgendaModule),
  ],
  controllers: [
    DraftPoolsController,
    DraftOverviewController,
    DraftController,
    DraftStreamController,
  ],
  providers: [
    DraftService,
    DraftEngineService,
    DraftEventsService,
    DraftStreamService,
    DraftDropListener,
  ],
  exports: [DraftCoreModule, DraftEngineService],
})
export class DraftModule {}
