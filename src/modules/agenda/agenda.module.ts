import { MongoBackend } from "@agendajs/mongo-backend";
import { buildMongoUri } from "@core/database/mongo-uri";
import { DiscordModule } from "@modules/discord/discord.module";
import { DraftModule } from "@modules/draft/draft.module";
import { HostedTournamentCoreModule } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament-core.module";
import { StageModule } from "@modules/stage/stage.module";
import { TelemetryModule } from "@modules/telemetry/telemetry.module";
import { TierListModule } from "@modules/tier-list/tier-list.module";
import { UploadsModule } from "@modules/upload/upload.module";
import { UserModule } from "@modules/user/user.module";
import { SiteStatusModule } from "@modules/site-status/site-status.module";
import { forwardRef, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Agenda } from "agenda";
import { AGENDA_CLIENT } from "./agenda.constants";
import { AgendaService } from "./agenda.service";

@Module({
  imports: [
    forwardRef(() => DraftModule),
    HostedTournamentCoreModule,
    TierListModule,
    DiscordModule,
    UploadsModule,
    UserModule,
    SiteStatusModule,
    StageModule,
    TelemetryModule,
  ],
  providers: [
    {
      provide: AGENDA_CLIENT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const address = buildMongoUri(configService);
        return new Agenda({
          backend: new MongoBackend({ address, collection: "jobs" }),
        });
      },
    },
    AgendaService,
  ],
  exports: [AgendaService],
})
export class AgendaModule {}
