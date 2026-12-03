import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { MAX_GRADE, NOTE_MAX_LENGTH } from "./power-ranking.domain";

export const MAX_BALLOT_GRADES = 256;

export class BallotGradeInputDto {
  @IsMongoId()
  team!: string;

  @IsInt()
  @Min(0)
  @Max(MAX_GRADE)
  @IsOptional()
  grade?: number | null;

  @IsInt()
  @Min(0)
  @Max(10_000)
  @IsOptional()
  order?: number;

  @IsObject()
  @IsOptional()
  factors?: Record<string, unknown>;

  @IsString()
  @MaxLength(NOTE_MAX_LENGTH)
  @IsOptional()
  note?: string;
}

export class BallotInputDto {
  @IsArray()
  @ArrayMaxSize(MAX_BALLOT_GRADES)
  @ValidateNested({ each: true })
  @Type(() => BallotGradeInputDto)
  grades!: BallotGradeInputDto[];
}
