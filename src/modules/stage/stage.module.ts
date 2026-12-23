import { DiscordModule } from "@modules/discord/discord.module";
import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { TeamModule } from "@modules/team/team.module";
import { TournamentLogCoreModule } from "@modules/tournament-log/tournament-log-core.module";
import { TierListModule } from "@modules/tier-list/tier-list.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { BracketAdvancementService } from "./bracket-advancement.service";
import { RoundStartService } from "./round-start.service";
import { SeasonPostsController } from "./season-posts.controller";
import { SeasonPostsService } from "./season-posts.service";
import { StageCoreModule } from "./stage-core.module";
import { StageController } from "./stage.controller";
import { StageService } from "./stage.service";
import { TournamentBracketController } from "./tournament-bracket.controller";
import { TournamentBracketService } from "./tournament-bracket.service";
import { TournamentMatchupController } from "./tournament-matchup.controller";
import { TournamentScheduleController } from "./tournament-schedule.controller";
import { TournamentScheduleService } from "./tournament-schedule.service";
import { TournamentTradeController } from "./tournament-trade.controller";
import { TournamentTradeService } from "./tournament-trade.service";

@Module({
  imports: [
    StageCoreModule,
    DraftCoreModule,
    TeamModule,
    LeagueMatchupModule,
    TierListModule,
    HostedTournamentCoreModule,
    UserModule,
    DiscordModule,
    TournamentLogCoreModule,
  ],
  controllers: [
    StageController,
    TournamentMatchupController,
    TournamentBracketController,
    TournamentTradeController,
    TournamentScheduleController,
    SeasonPostsController,
  ],
  providers: [
    StageService,
    BracketAdvancementService,
    TournamentBracketService,
    TournamentTradeService,
    TournamentScheduleService,
    RoundStartService,
    SeasonPostsService,
  ],
  exports: [RoundStartService, SeasonPostsService],
})
export class StageModule {}
