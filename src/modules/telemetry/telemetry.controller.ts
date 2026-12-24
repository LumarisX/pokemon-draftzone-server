import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { TelemetryService } from "./telemetry.service";

@Controller("telemetry")
export class TelemetryController {
  constructor(private readonly telemetry: TelemetryService) {}

  @Post()
  @HttpCode(204)
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  accept(
    @Body() body: unknown,
    @Headers("user-agent") userAgent?: string,
  ): void {
    this.telemetry.accept(body, userAgent);
  }
}
