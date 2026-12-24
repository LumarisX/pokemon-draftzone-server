import { AppCacheModule } from "@core/cache/app-cache.module";
import { DatabaseModule } from "@core/database/database.module";
import { buildMongoUri, describeMongoUri } from "@core/database/mongo-uri";
import { StorageModule } from "@core/storage/storage.module";
import { AdminModule } from "@modules/admin/admin.module";
import { AgendaModule } from "@modules/agenda/agenda.module";
import { ArchiveModule } from "@modules/archive/archive.module";
import { ChatModule } from "@modules/chat/chat.module";
import { DataModule } from "@modules/data/data.module";
import { DraftModule } from "@modules/draft/draft.module";
import { ErrorReportModule } from "@modules/error-report/error-report.module";
import { LeaguesHomeModule } from "@modules/leagues-home/leagues-home.module";
import { LeagueModule } from "@modules/league/league.modules";
import { MatchupModule } from "@modules/matchup/matchup.module";
import { PlannerModule } from "@modules/planner/planner.module";
import { PowerRankingModule } from "@modules/power-ranking/power-ranking.module";
import { ProfileModule } from "@modules/profile/profile.module";
import { ReplayLegacyModule } from "@modules/replay-analysis-legacy/replay-legacy.module";
import { ReplayAnalysisModule } from "@modules/replay-analyzer/replay-analysis.module";
import { StageModule } from "@modules/stage/stage.module";
import { TeamIdentityModule } from "@modules/team-identity/team-identity.module";
import { TeambuilderModule } from "@modules/teambuilder/teambuilder.module";
import { TelemetryModule } from "@modules/telemetry/telemetry.module";
import { TierListModule } from "@modules/tier-list/tier-list.module";
import { TournamentAdModule } from "@modules/tournament-ad/tournament-ad.module";
import { TournamentLogModule } from "@modules/tournament-log/tournament-log.module";
import { TournamentModule } from "@modules/tournament/tournament.module";
import { UploadsModule } from "@modules/upload/upload.module";
import { UserModule } from "@modules/user/user.module";
import { WebhookModule } from "@modules/webhook/webhook.module";
import { GlobalThrottlerGuard } from "@core/guards/global-throttler.guard";
import { requestHandoff } from "@core/request/request-handoff";
import {
  Logger,
  MiddlewareConsumer,
  Module,
  NestModule,
} from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { MongooseModule } from "@nestjs/mongoose";
import { ThrottlerModule } from "@nestjs/throttler";
import { AuthModule } from "./modules/auth/auth.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    AppCacheModule,
    EventEmitterModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),

    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const dbLogger = new Logger("Database");

        const uri = buildMongoUri(configService);

        dbLogger.log(`Connecting to MongoDB at ${describeMongoUri(uri)}`);

        return {
          uri,

          connectionFactory: async (connection) => {
            connection.on("connected", () => {
              dbLogger.log("MongoDB connected successfully.");
            });

            connection.on("disconnected", () => {
              dbLogger.warn("MongoDB disconnected.");
            });

            connection.on("reconnected", () => {
              dbLogger.log("MongoDB reconnected.");
            });

            connection.on("error", (error: { stack: any }) => {
              dbLogger.error(
                "MongoDB connection error (post-initialization):",
                error.stack,
              );
            });

            return connection;
          },
        };
      },
    }),
    DatabaseModule,
    AdminModule,
    AgendaModule,
    ArchiveModule,
    AuthModule,
    ChatModule,
    LeaguesHomeModule,
    DataModule,
    DraftModule,
    ErrorReportModule,
    StageModule,
    LeagueModule,
    MatchupModule,
    PlannerModule,
    PowerRankingModule,
    ProfileModule,
    ReplayAnalysisModule,
    ReplayLegacyModule,
    StorageModule,
    TeamIdentityModule,
    TeambuilderModule,
    TelemetryModule,
    TierListModule,
    TournamentAdModule,
    TournamentLogModule,
    TournamentModule,
    UploadsModule,
    UserModule,
    WebhookModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: GlobalThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(requestHandoff).forRoutes("{*path}");
  }
}
