import { DiscordModule } from "@modules/discord/discord.module";
import { UserModule } from "@modules/user/user.module";
import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { text } from "express";
import { HealthController } from "./health.controller";
import { RequestMetricsMiddleware } from "./request-metrics.middleware";
import { TelemetryAdminController } from "./telemetry-admin.controller";
import { TelemetryAlertsService } from "./telemetry-alerts.service";
import {
  TelemetryCounterEntity,
  TelemetryCounterSchema,
} from "./telemetry-counter.schema";
import {
  TelemetryProblemEntity,
  TelemetryProblemSchema,
} from "./telemetry-problem.schema";
import { TelemetryReportService } from "./telemetry-report.service";
import { TelemetryController } from "./telemetry.controller";
import { TelemetryRepository } from "./telemetry.repository";
import { TelemetryService } from "./telemetry.service";

@Module({
  imports: [
    DiscordModule,
    UserModule,
    MongooseModule.forFeature([
      { name: TelemetryCounterEntity.name, schema: TelemetryCounterSchema },
      { name: TelemetryProblemEntity.name, schema: TelemetryProblemSchema },
    ]),
  ],
  controllers: [TelemetryController, TelemetryAdminController, HealthController],
  providers: [
    TelemetryService,
    TelemetryRepository,
    TelemetryAlertsService,
    TelemetryReportService,
  ],
  exports: [TelemetryReportService],
})
export class TelemetryModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestMetricsMiddleware).forRoutes("{*path}");
    consumer
      .apply(text({ type: "text/plain", limit: "32kb" }))
      .forRoutes(TelemetryController);
  }
}
