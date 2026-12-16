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
import { ROLES, Role, trim, trimLower } from '../common/common';

export class AddMemberDto {
  @trimLower()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsIn(ROLES)
  role!: Role;
}

export class UpdateMemberRoleDto {
  @IsIn(ROLES)
  role!: Role;
}

export class UpdateOrganizationDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;
}

/**
 * Legal profile printed on invoices. Absent = unchanged, null = clear
 * (except name, which cannot be cleared). ICE is 15 digits when present.
 */
export class UpdateOrganizationSettingsDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.legalName !== undefined && dto.legalName !== null)
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  legalName?: string | null;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.ice !== undefined && dto.ice !== null)
  @IsString()
  @Matches(/^\d{15}$/, { message: 'ice must be exactly 15 digits' })
  ice?: string | null;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.taxId !== undefined && dto.taxId !== null)
  @IsString()
  @MaxLength(32)
  taxId?: string | null;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.rc !== undefined && dto.rc !== null)
  @IsString()
  @MaxLength(64)
  rc?: string | null;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.address !== undefined && dto.address !== null)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @trim()
  @ValidateIf((dto: UpdateOrganizationSettingsDto) => dto.phone !== undefined && dto.phone !== null)
  @IsString()
  @MaxLength(32)
  @Matches(/^[+0-9][0-9 .()/-]*$/, {
    message: 'phone may only contain digits, spaces and + . ( ) / -',
  })
  phone?: string | null;
}
