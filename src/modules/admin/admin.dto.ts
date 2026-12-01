import { UserRole } from "@modules/user/user.schema";
import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

export const ADMIN_NOTE_MAX_LENGTH = 300;

export const GRANTABLE_ROLES = [
  UserRole.ADMIN,
  UserRole.DEV,
  UserRole.TOURNAMENT_CREATOR,
] as const;

export const OWNER_GRANTED_ROLES: readonly UserRole[] = [
  UserRole.ADMIN,
  UserRole.DEV,
];

const trimString = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class AccountNoteDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  profileId!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(ADMIN_NOTE_MAX_LENGTH)
  note!: string;
}

export class AccountSearchDto {
  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  q!: string;
}

export class SetAccountRolesDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  profileId!: string;

  @IsArray()
  @ArrayMaxSize(GRANTABLE_ROLES.length)
  @ArrayUnique()
  @IsIn(GRANTABLE_ROLES, { each: true })
  roles!: UserRole[];

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(ADMIN_NOTE_MAX_LENGTH)
  note!: string;
}

export class TransferAccountDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  newAccountProfileId!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  existingAccountProfileId!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(ADMIN_NOTE_MAX_LENGTH)
  note!: string;
}

export class ResetDisplayNameDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  profileId!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(ADMIN_NOTE_MAX_LENGTH)
  note!: string;
}
