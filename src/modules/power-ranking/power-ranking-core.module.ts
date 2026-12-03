import { DraftCoreModule } from "@modules/draft/draft-core.module";
import { LeagueMatchupModule } from "@modules/matchup/sub-modules/league-matchup/league-matchup.module";
import { StageCoreModule } from "@modules/stage/stage-core.module";
import { TeamModule } from "@modules/team/team.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { Module } from "@nestjs/common";
import { PersonAchievementsService } from "./person-achievements.service";
import { MongooseModule } from "@nestjs/mongoose";
import { PowerRankingRepository } from "./power-ranking.repository";
import {
  RankingBallotEntity,
  RankingBallotSchema,
  RankingGradeEventEntity,
  RankingGradeEventSchema,
  RankingSnapshotEntity,
  RankingSnapshotSchema,
} from "./power-ranking.schema";
import { PreseasonService } from "./preseason.service";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: RankingBallotEntity.name, schema: RankingBallotSchema },
      { name: RankingGradeEventEntity.name, schema: RankingGradeEventSchema },
      { name: RankingSnapshotEntity.name, schema: RankingSnapshotSchema },
    ]),
    DraftCoreModule,
    TeamModule,
    StageCoreModule,
    LeagueMatchupModule,
    HostedTournamentCoreModule,
  ],
  providers: [PowerRankingRepository, PreseasonService, PersonAchievementsService],
  exports: [PowerRankingRepository, PreseasonService, PersonAchievementsService],
})
export class PowerRankingCoreModule {}
