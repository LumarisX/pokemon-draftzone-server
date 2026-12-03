import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { PowerRankingCoreModule } from "./power-ranking-core.module";
import { PowerRankingController } from "./power-ranking.controller";
import { PowerRankingService } from "./power-ranking.service";

@Module({
  imports: [
    PowerRankingCoreModule,
    HostedTournamentCoreModule,
    DraftCoreModule,
    UserModule,
  ],
  controllers: [PowerRankingController],
  providers: [PowerRankingService],
})
export class PowerRankingModule {}
