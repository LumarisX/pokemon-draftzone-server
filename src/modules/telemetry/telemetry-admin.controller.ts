import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { Roles } from "@modules/auth/roles.decorator";
import { RolesGuard } from "@modules/auth/roles.guard";
import { UserRole } from "@modules/user/user.schema";
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from "@nestjs/common";
import { TelemetryReportService } from "./telemetry-report.service";
import { ReportQueryDto, SetFixedDto } from "./telemetry.dto";

@Controller("admin/telemetry")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.OWNER)
export class TelemetryAdminController {
  constructor(private readonly reports: TelemetryReportService) {}

  @Get("health")
  health(@Query() { days }: ReportQueryDto) {
    return this.reports.health(days ?? 7);
  }

  @Get("usage")
  usage(@Query() { days }: ReportQueryDto) {
    return this.reports.usage(days ?? 30);
  }

  @Patch("problems/:key")
  setFixed(@Param("key") key: string, @Body() { fixed }: SetFixedDto) {
    return this.reports.setFixed(key, fixed);
  }
}
