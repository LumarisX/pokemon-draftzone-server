import { ChatModule } from "@modules/chat/chat.module";
import { CoachEntity, CoachSchema } from "@modules/coach/coach.schema";
import { DraftEntity, DraftSchema } from "@modules/draft/draft.schema";
import { LeagueEntity, LeagueSchema } from "@modules/league/league.schema";
import {
  LeagueMatchupEntity,
  LeagueMatchupSchema,
} from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { StageEntity, StageSchema } from "@modules/stage/stage.schema";
import { TeamEntity, TeamSchema } from "@modules/team/team.schema";
import {
  TierListEntity,
  TierListSchema,
} from "@modules/tier-list/tier-list.schema";
import {
  TournamentApplicationEntity,
  TournamentApplicationSchema,
} from "@modules/tournament-application/tournament-application.schema";
import {
  TournamentLogEntity,
  TournamentLogSchema,
} from "@modules/tournament-log/tournament-log.schema";
import {
  HostedTournamentEntity,
  HostedTournamentSchema,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { UserEntity, UserSchema } from "@modules/user/user.schema";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AdminAccountService } from "./admin-account.service";
import { AdminAuditRepository } from "./admin-audit.repository";
import { AdminAuditEntity, AdminAuditSchema } from "./admin-audit.schema";
import { AdminLeagueRepository } from "./admin-league.repository";
import { AdminLeagueService } from "./admin-league.service";
import { AdminController } from "./admin.controller";
import { AdminRepository } from "./admin.repository";
import { AdminService } from "./admin.service";

@Module({
  imports: [
    UserModule,
    ChatModule,
    MongooseModule.forFeature([
      { name: UserEntity.name, schema: UserSchema },
      { name: AdminAuditEntity.name, schema: AdminAuditSchema },
      { name: LeagueEntity.name, schema: LeagueSchema },
      { name: HostedTournamentEntity.name, schema: HostedTournamentSchema },
      { name: TierListEntity.name, schema: TierListSchema },
      { name: TeamEntity.name, schema: TeamSchema },
      { name: CoachEntity.name, schema: CoachSchema },
      { name: DraftEntity.name, schema: DraftSchema },
      { name: StageEntity.name, schema: StageSchema },
      { name: LeagueMatchupEntity.name, schema: LeagueMatchupSchema },
      {
        name: TournamentApplicationEntity.name,
        schema: TournamentApplicationSchema,
      },
      { name: TournamentLogEntity.name, schema: TournamentLogSchema },
    ]),
  ],
  controllers: [AdminController],
  providers: [
    AdminService,
    AdminAccountService,
    AdminRepository,
    AdminAuditRepository,
    AdminLeagueService,
    AdminLeagueRepository,
  ],
})
export class AdminModule {}
