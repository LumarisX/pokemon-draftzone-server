import { Type } from "class-transformer";
import { IsBoolean, IsIn, IsOptional } from "class-validator";

export const REPORT_DAYS = [7, 30, 90, 365];

export class ReportQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsIn(REPORT_DAYS)
  days?: number;
}

export class SetFixedDto {
  @IsBoolean()
  fixed!: boolean;
}
