import { Type } from "class-transformer";
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  UnlockableDto,
  UpdateTierListDto,
} from "./tier-list.dto";

export class BlankTierListDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MinLength(1)
  format!: string;

  @IsString()
  @MinLength(1)
  ruleset!: string;
}

export class AttachTierListDto extends UnlockableDto {
  @IsString()
  @IsOptional()
  tierListSlug?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  version?: number;

  @IsBoolean()
  @IsOptional()
  organizersCanEdit?: boolean;

  @ValidateNested()
  @Type(() => BlankTierListDto)
  @IsOptional()
  blank?: BlankTierListDto;
}

export class CopyForTournamentDto {
  @IsInt()
  @Min(0)
  @IsOptional()
  version?: number;
}

export class SwapPreviewDto {
  @IsString()
  @MinLength(1)
  from!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  version?: number;
}

export class UpdateTournamentTierListDto
  extends UpdateTierListDto
  implements UnlockableDto
{
  @IsBoolean()
  @IsOptional()
  unlocked?: boolean;

  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;

  @IsBoolean()
  @IsOptional()
  shared?: boolean;
}

export class TournamentTierListSettingsDto extends UnlockableDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @IsOptional()
  name?: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  description?: string;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  format?: string;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  ruleset?: string;

  @IsBoolean()
  @IsOptional()
  shared?: boolean;
}
