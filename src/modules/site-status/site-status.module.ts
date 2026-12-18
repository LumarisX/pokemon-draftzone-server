import { Module } from "@nestjs/common";
import { SiteStatusService } from "./site-status.service";

@Module({
  providers: [SiteStatusService],
  exports: [SiteStatusService],
})
export class SiteStatusModule {}
