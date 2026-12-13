import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  Max,
  Min,
  IsBoolean,
  IsNumber,
  ValidateNested,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  IsIn,
} from "class-validator";
import { KO_NOTE_MAX_LENGTH, MAX_KOS_PER_GAME } from "@modules/matchup/domain/kos";
import { HasUniqueVictims } from "@modules/matchup/domain/kos.dto";
import { IsMatchStatTuple, MatchStatData } from "../external-matchup.dto";
import { MATCH_WINNERS, MatchWinner } from "./external-matchup-match.schema";

export class TeamStatDataDto {
  @IsMatchStatTuple()
  stats!: MatchStatData[];

  @IsNumber()
  @Min(0)
  @Max(99)
  score!: number;
}

export class MatchPokemonRefDto {
  @IsIn(MATCH_WINNERS)
  team!: MatchWinner;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  pokemon!: string;
}

export class MatchKoDto {
  @ValidateNested()
  @Type(() => MatchPokemonRefDto)
  victim!: MatchPokemonRefDto;

  @ValidateNested()
  @IsOptional()
  @Type(() => MatchPokemonRefDto)
  attacker?: MatchPokemonRefDto;

  @IsBoolean()
  indirect!: boolean;

  @IsString()
  @MaxLength(KO_NOTE_MAX_LENGTH)
  @IsOptional()
  note?: string;
}

export class ExternalMatchDto {
  @ValidateNested()
  @Type(() => TeamStatDataDto)
  aTeam!: TeamStatDataDto;

  @ValidateNested()
  @IsOptional()
  @Type(() => TeamStatDataDto)
  bTeam?: TeamStatDataDto;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  @IsOptional()
  replay?: string;

  @IsIn(MATCH_WINNERS)
  @IsOptional()
  winner?: MatchWinner;

  @IsArray()
  @ArrayMaxSize(MAX_KOS_PER_GAME)
  @IsOptional()
  @ValidateNested({ each: true })
  @HasUniqueVictims()
  @Type(() => MatchKoDto)
  kos?: MatchKoDto[];
}
