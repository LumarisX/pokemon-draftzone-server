import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
  ValidateNested,
} from "class-validator";
import { isReservedTierName, RESERVED_TIER_NAMES } from "./tier-list.domain";
import { TIER_LIST_VISIBILITIES, TierListVisibility } from "./tier-list.schema";

function NotReservedTierName() {
  return ValidateBy({
    name: "notReservedTierName",
    validator: {
      validate: (value) => typeof value !== "string" || !isReservedTierName(value),
      defaultMessage: () =>
        `${RESERVED_TIER_NAMES.join(", ")} are built-in groups; pick another tier name`,
    },
  });
}

export const MAX_TAGS = 8;

export class OrganizerEditingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  editableBy?: string;
}

export class UnlockableDto {
  @IsBoolean()
  @IsOptional()
  unlocked?: boolean;

  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;
}

export class DraftCountDto {
  @IsInt()
  @Min(0)
  min!: number;

  @IsInt()
  @Min(0)
  max!: number;
}

export class UpdateTierListSettingsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @IsOptional()
  name?: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  description?: string;

  @IsIn(TIER_LIST_VISIBILITIES)
  @IsOptional()
  visibility?: TierListVisibility;

  @IsArray()
  @ArrayMaxSize(MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(24, { each: true })
  @IsOptional()
  tags?: string[];

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  format?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  ruleset?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsOptional()
  editableBy?: string | null;
}

export class TierListPokemonInputDto {
  @IsString()
  @MaxLength(64)
  id!: string;

  @IsString()
  @MaxLength(64)
  name!: string;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string;

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  bannedAbilities?: string[];

  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  formes?: string[];
}

export class TierListTierInputDto {
  @IsString()
  @MaxLength(64)
  @IsOptional()
  id?: string;

  @IsString()
  @MaxLength(64)
  @NotReservedTierName()
  name!: string;

  @IsInt()
  @Min(-999)
  @Max(9999)
  @IsOptional()
  cost?: number | null;

  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => TierListPokemonInputDto)
  pokemon!: TierListPokemonInputDto[];
}

export class UpdateTierListDto {
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => TierListTierInputDto)
  tiers!: TierListTierInputDto[];

  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => TierListPokemonInputDto)
  @IsOptional()
  banned?: TierListPokemonInputDto[];

  @IsInt()
  @Min(0)
  @IsOptional()
  version?: number;

  @IsIn(["edit", "import"])
  @IsOptional()
  kind?: "edit" | "import";

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  bannedMoves?: string[];

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  bannedAbilities?: string[];
}

export class BrowseTierListsDto {
  @IsIn(["mine", "leagues", "saved", "public", "featured"])
  @IsOptional()
  scope?: "mine" | "leagues" | "saved" | "public" | "featured";

  @IsString()
  @MaxLength(100)
  @IsOptional()
  q?: string;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  format?: string;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  ruleset?: string;

  @IsString()
  @MaxLength(24)
  @IsOptional()
  tag?: string;

  @IsString()
  @MaxLength(60)
  @IsOptional()
  pokemon?: string;

  @IsIn(["true"])
  @IsOptional()
  official?: "true";

  @IsIn(["true"])
  @IsOptional()
  officialFirst?: "true";

  @IsIn(["true"])
  @IsOptional()
  featuredFirst?: "true";

  @IsIn(["updated", "forks", "uses", "name"])
  @IsOptional()
  sort?: "updated" | "forks" | "uses" | "name";

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  @IsOptional()
  limit?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  @IsOptional()
  skip?: number;
}

export class CreateTierListDto extends OrganizerEditingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  description?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  format!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  ruleset!: string;

  @IsArray()
  @ArrayMaxSize(MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(24, { each: true })
  @IsOptional()
  tags?: string[];

  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => TierListTierInputDto)
  @IsOptional()
  tiers?: TierListTierInputDto[];

  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => TierListPokemonInputDto)
  @IsOptional()
  banned?: TierListPokemonInputDto[];

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  bannedMoves?: string[];

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  bannedAbilities?: string[];
}

export class ForkTierListDto extends OrganizerEditingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @IsOptional()
  name?: string;
}

export class RevertTierListDto {
  @IsInt()
  @Min(0)
  version!: number;
}

export class CompareTierListDto {
  @IsString()
  @MaxLength(64)
  @IsOptional()
  with?: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  rev?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  at?: number;
}

export class RevisionPageDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  before?: number;
}

export class SetFeaturedDto {
  @IsBoolean()
  featured!: boolean;
}

export class SetOfficialDto {
  @IsBoolean()
  official!: boolean;
}
