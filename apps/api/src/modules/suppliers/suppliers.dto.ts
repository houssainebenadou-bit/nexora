import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim, trimLower } from '../common/common';

const PHONE_PATTERN = /^[+0-9][0-9 .()/-]*$/;
const PHONE_MESSAGE = 'phone may only contain digits, spaces and + . ( ) / -';
/** Moroccan ICE (Identifiant Commun de l'Entreprise): 15 digits. */
export const ICE_PATTERN = /^\d{15}$/;
export const ICE_MESSAGE = 'ice must be exactly 15 digits';

export class CreateSupplierDto {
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
  @Matches(ICE_PATTERN, { message: ICE_MESSAGE })
  ice?: string;
}

export class UpdateSupplierDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  /** Absent = unchanged, null = clear (same for the fields below). */
  @trimLower()
  @ValidateIf((dto: UpdateSupplierDto) => dto.email !== undefined && dto.email !== null)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @trim()
  @ValidateIf((dto: UpdateSupplierDto) => dto.phone !== undefined && dto.phone !== null)
  @IsString()
  @MaxLength(32)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string | null;

  @trim()
  @ValidateIf((dto: UpdateSupplierDto) => dto.address !== undefined && dto.address !== null)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @trim()
  @ValidateIf((dto: UpdateSupplierDto) => dto.ice !== undefined && dto.ice !== null)
  @IsString()
  @Matches(ICE_PATTERN, { message: ICE_MESSAGE })
  ice?: string | null;
}

export class SearchSuppliersDto {
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}
