import {
  IsDefined,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim, trimLower } from './common';

const PHONE_PATTERN = /^[+0-9][0-9 .()/-]*$/;
const PHONE_MESSAGE = 'phone may only contain digits, spaces and + . ( ) / -';

/** Cap for the free-text internal customer notes (Customer 360). */
export const CUSTOMER_NOTES_MAX_LENGTH = 5000;

export class CreateCustomerDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @trimLower()
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(CUSTOMER_NOTES_MAX_LENGTH)
  notes?: string;
}

export class UpdateCustomerDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  /** Absent = unchanged, null = clear. */
  @trimLower()
  @ValidateIf((dto: UpdateCustomerDto) => dto.email !== undefined && dto.email !== null)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @trim()
  @ValidateIf((dto: UpdateCustomerDto) => dto.phone !== undefined && dto.phone !== null)
  @IsString()
  @MaxLength(32)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string | null;

  @trim()
  @ValidateIf((dto: UpdateCustomerDto) => dto.address !== undefined && dto.address !== null)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  /** Absent = unchanged, null/empty = clear. */
  @trim()
  @ValidateIf((dto: UpdateCustomerDto) => dto.notes !== undefined && dto.notes !== null)
  @IsString()
  @MaxLength(CUSTOMER_NOTES_MAX_LENGTH)
  notes?: string | null;
}

/** PATCH /customers/:id/notes — notes is required; null/empty clears. */
export class UpdateCustomerNotesDto {
  @trim()
  @IsDefined()
  @ValidateIf((dto: UpdateCustomerNotesDto) => dto.notes !== null)
  @IsString()
  @MaxLength(CUSTOMER_NOTES_MAX_LENGTH)
  notes!: string | null;
}

export class SearchCustomersDto {
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** "true" also returns archived customers (for the archive view). */
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}
