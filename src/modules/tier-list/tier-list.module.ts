import { DraftEntity, DraftSchema } from "@modules/draft/draft.schema";
import { LeagueCoreModule } from "@modules/league/league-core.module";
import { TeamModule } from "@modules/team/team.module";
import { TournamentLogCoreModule } from "@modules/tournament-log/tournament-log-core.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import {
  HostedTournamentEntity,
  HostedTournamentSchema,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { UserModule } from "@modules/user/user.module";
import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { ImportAliasRepository } from "./import/import-alias.repository";
import { ImportAliasEntity, ImportAliasSchema } from "./import/import-alias.schema";
import { TierListImportService } from "./import/tier-list-import.service";
import { DraftRulesLockService } from "./draft-rules-lock.service";
import { TierListAccessService } from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import {
  TierListRevisionEntity,
  TierListRevisionSchema,
} from "./tier-list-revision.schema";
import { TierListSaveRepository } from "./tier-list-save.repository";
import { TierListSaveEntity, TierListSaveSchema } from "./tier-list-save.schema";
import { TierListController } from "./tier-list.controller";
import { TierListRepository } from "./tier-list.repository";
import { TierListEntity, TierListSchema } from "./tier-list.schema";
import { TierListService } from "./tier-list.service";
import { TournamentTierListController } from "./tournament-tier-list.controller";
import { TournamentTierListService } from "./tournament-tier-list.service";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TierListEntity.name, schema: TierListSchema },
      { name: TierListRevisionEntity.name, schema: TierListRevisionSchema },
      { name: TierListSaveEntity.name, schema: TierListSaveSchema },
      { name: ImportAliasEntity.name, schema: ImportAliasSchema },
      { name: HostedTournamentEntity.name, schema: HostedTournamentSchema },
      { name: DraftEntity.name, schema: DraftSchema },
    ]),
    HostedTournamentCoreModule,
    LeagueCoreModule,
    TeamModule,
    TournamentLogCoreModule,
    UserModule,
  ],
  controllers: [TierListController, TournamentTierListController],
  providers: [
    TierListService,
    TierListRepository,
    TierListRevisionRepository,
    TierListSaveRepository,
    ImportAliasRepository,
    TierListAccessService,
    DraftRulesLockService,
    TierListHistoryService,
    TierListImportService,
    TournamentTierListService,
  ],
  exports: [TierListRepository, TierListAccessService, TierListHistoryService],
})
export class TierListModule {}
