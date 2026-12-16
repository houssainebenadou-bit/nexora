import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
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
import { trim } from '../common/common';

export const PROMO_TYPES = ['PERCENT', 'FIXED'] as const;
export type PromoType = (typeof PROMO_TYPES)[number];

/** Codes are stored and looked up upper-cased (case-insensitive entry). */
export const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
export const PROMO_CODE_MESSAGE =
  'code must be 2-32 characters: letters, digits, "-" or "_" (stored upper-case)';

/** Decimal(12,2) ceiling for FIXED values / minimum subtotals. */
export const MAX_PROMO_AMOUNT = 9_999_999_999.99;

const trimUpper = () =>
  Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  );

/**
 * Cross-field rules (PERCENT 0-90, FIXED > 0, validFrom <= validUntil,
 * maxUses >= usedCount) live in PromosService.validateDefinition so
 * PATCH merges are validated against the merged row, not the patch.
 */
export class CreatePromoDto {
  @trimUpper()
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  @Matches(PROMO_CODE_PATTERN, { message: PROMO_CODE_MESSAGE })
  code!: string;

  @IsIn(PROMO_TYPES)
  type!: PromoType;

  /** PERCENT: percent (0-90). FIXED: HT amount in MAD (> 0). */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PROMO_AMOUNT)
  value!: number;

  /** Minimum pre-discount HT subtotal for the code to apply. */
  @ValidateIf((dto: CreatePromoDto) => dto.minSubtotalHt !== undefined && dto.minSubtotalHt !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PROMO_AMOUNT)
  minSubtotalHt?: number | null;

  /** Absent/null = unlimited uses. */
  @ValidateIf((dto: CreatePromoDto) => dto.maxUses !== undefined && dto.maxUses !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxUses?: number | null;

  @ValidateIf((dto: CreatePromoDto) => dto.validFrom !== undefined && dto.validFrom !== null)
  @IsDateString()
  validFrom?: string | null;

  @ValidateIf((dto: CreatePromoDto) => dto.validUntil !== undefined && dto.validUntil !== null)
  @IsDateString()
  validUntil?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Optional: restrict the code to one customer of the organization. */
  @trim()
  @ValidateIf((dto: CreatePromoDto) => dto.customerId !== undefined && dto.customerId !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  customerId?: string | null;
}

/** PATCH: absent = unchanged, null = clear (nullable fields only). */
export class UpdatePromoDto {
  @trimUpper()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  @Matches(PROMO_CODE_PATTERN, { message: PROMO_CODE_MESSAGE })
  code?: string;

  @IsOptional()
  @IsIn(PROMO_TYPES)
  type?: PromoType;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PROMO_AMOUNT)
  value?: number;

  @ValidateIf((dto: UpdatePromoDto) => dto.minSubtotalHt !== undefined && dto.minSubtotalHt !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PROMO_AMOUNT)
  minSubtotalHt?: number | null;

  @ValidateIf((dto: UpdatePromoDto) => dto.maxUses !== undefined && dto.maxUses !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxUses?: number | null;

  @ValidateIf((dto: UpdatePromoDto) => dto.validFrom !== undefined && dto.validFrom !== null)
  @IsDateString()
  validFrom?: string | null;

  @ValidateIf((dto: UpdatePromoDto) => dto.validUntil !== undefined && dto.validUntil !== null)
  @IsDateString()
  validUntil?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @trim()
  @ValidateIf((dto: UpdatePromoDto) => dto.customerId !== undefined && dto.customerId !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  customerId?: string | null;
}
