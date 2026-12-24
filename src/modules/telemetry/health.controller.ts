import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { Controller, Get } from "@nestjs/common";
import { TelemetryRepository } from "./telemetry.repository";

@Controller("health")
export class HealthController {
  constructor(private readonly repository: TelemetryRepository) {}

  @Get()
  async check(): Promise<{ ok: true }> {
    if (!(await this.repository.databaseAnswers()))
      throw new PDZError(ErrorCodes.SYSTEM.DATABASE_UNAVAILABLE);
    return { ok: true };
  }
}
