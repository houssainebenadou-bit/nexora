import {
  IsDefined,
  IsEmail,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim, trimLower } from '../common/common';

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

  /**
   * Standing customer pricing: percent HT discount on orders without
   * a promo code (0-90). Setting a non-zero value is ADMIN+ (enforced
   * in the service; customer creation itself is MEMBER+).
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(90)
  discountPercent?: number;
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

  /** Standing discount percent (0-90); absent = unchanged. ADMIN+
   *  via the customers:update permission on the endpoint. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(90)
  discountPercent?: number;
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
