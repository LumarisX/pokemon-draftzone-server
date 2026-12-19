import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class PlannerQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  ruleset!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(600)
  team!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  tierList?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  league?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  tournament?: string;
}
