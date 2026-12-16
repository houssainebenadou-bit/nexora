import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim } from '../common/common';
import { MAX_UNIT_PRICE } from '../products/products.dto';

export const EXPENSE_CATEGORIES = [
  'RENT',
  'SALARIES',
  'UTILITIES',
  'TRANSPORT',
  'MARKETING',
  'TAXES',
  'OTHER',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const PAYMENT_METHODS = ['CASH', 'BANK', 'CARD'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export class CreateExpenseDto {
  @IsIn(EXPENSE_CATEGORIES)
  category!: ExpenseCategory;

  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  label!: string;

  /** Strictly positive, at most 2 decimals (Decimal(12,2)). */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_UNIT_PRICE)
  amount!: number;

  /** ISO date/datetime the expense belongs to. */
  @IsDateString()
  date!: string;

  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  paymentMethod?: PaymentMethod;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  supplierId?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateExpenseDto {
  @IsOptional()
  @IsIn(EXPENSE_CATEGORIES)
  category?: ExpenseCategory;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  label?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_UNIT_PRICE)
  amount?: number;

  @IsOptional()
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  paymentMethod?: PaymentMethod;

  /** Absent = unchanged, null = clear supplier, string = set. */
  @trim()
  @ValidateIf(
    (dto: UpdateExpenseDto) =>
      dto.supplierId !== undefined && dto.supplierId !== null,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  supplierId?: string | null;

  /** Absent = unchanged, null = clear note. */
  @ValidateIf(
    (dto: UpdateExpenseDto) => dto.note !== undefined && dto.note !== null,
  )
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class ListExpensesDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(EXPENSE_CATEGORIES)
  category?: ExpenseCategory;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class TreasurySummaryDto {
  /** Preset window in days; ignored when from/to are given. */
  @IsOptional()
  @IsIn(['30', '90', '365'])
  days?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
