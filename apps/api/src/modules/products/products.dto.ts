import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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

const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SKU_MESSAGE =
  'sku may only contain letters, numbers, dots, underscores and hyphens';
/** Decimal(12, 2) in the database: at most 9,999,999,999.99. */
export const MAX_UNIT_PRICE = 9_999_999_999.99;
export const MAX_STOCK = 1_000_000;
/** Moroccan TVA rates (percent). */
export const TAX_RATES = [0, 7, 10, 14, 20] as const;

export class CreateProductDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(SKU_PATTERN, { message: SKU_MESSAGE })
  sku!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  unitPrice!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  initialStock?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  reorderLevel?: number;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  categoryId?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  costPrice?: number;

  @IsOptional()
  @IsIn(TAX_RATES)
  taxRate?: number;

  /** Warehouse receiving the initial stock (default warehouse if absent). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;

  /** Alias of warehouseId for the initial stock placement. */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  initialWarehouseId?: string;

  /** Track stock per lot/expiry (initial stock becomes a lot). */
  @IsOptional()
  @IsBoolean()
  trackLots?: boolean;

  /** Lot number for the initial stock (default: LEGACY). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  lotNumber?: string;

  /** Expiry date (ISO) for the initial stock lot. */
  @IsOptional()
  @IsDateString()
  expiryDate?: string;

  /** "true" also returns archived products (for the archive view). */
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

export class UpdateProductDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(SKU_PATTERN, { message: SKU_MESSAGE })
  sku?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  unitPrice?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  reorderLevel?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  costPrice?: number;

  @IsOptional()
  @IsIn(TAX_RATES)
  taxRate?: number;

  /** Absent = unchanged, null = clear category, string = set category. */
  @trim()
  @ValidateIf((dto: UpdateProductDto) => dto.categoryId !== undefined && dto.categoryId !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  categoryId?: string | null;

  /**
   * Switch lot tracking on/off. Enabling creates LEGACY lots covering
   * existing stock; disabling is blocked while lots with an expiry
   * date still hold stock (see ProductsService.update).
   */
  @IsOptional()
  @IsBoolean()
  trackLots?: boolean;
}

export class StockMovementDto {
  @IsInt()
  @Min(-MAX_STOCK)
  @Max(MAX_STOCK)
  quantity!: number;

  @trim()
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  reason!: string;

  /** Warehouse the movement applies to (default warehouse if absent). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;

  /** Lot number for an inbound movement (trackLots products). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  lotNumber?: string;

  /** Expiry date (ISO) for an inbound movement lot. */
  @IsOptional()
  @IsDateString()
  expiryDate?: string;
}

export class SearchProductsDto {
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  categoryId?: string;

  /** "true" also returns archived products (for the archive view). */
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

export class ListLotsDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;
}

/**
 * Rows are validated one by one in the service so a bad row is reported
 * in `errors` instead of failing the whole import (partial success).
 */
export class ImportProductsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  rows!: unknown[];

  /** Warehouse receiving every row's initial stock (default if absent). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;
}

export interface ImportProductRow {
  name: string;
  sku: string;
  unitPrice: number;
  initialStock?: number;
  reorderLevel?: number;
  categoryName?: string;
  costPrice?: number;
  taxRate?: number;
  trackLots?: boolean;
  lotNumber?: string;
  expiryDate?: string;
}

const IMPORT_FIELDS = new Set([
  'name',
  'sku',
  'unitPrice',
  'initialStock',
  'reorderLevel',
  'categoryName',
  'costPrice',
  'taxRate',
  'trackLots',
  'lotNumber',
  'expiryDate',
]);

/** Validate one import row; returns the cleaned row or an error message. */
export function validateImportRow(
  raw: unknown,
): { row: ImportProductRow } | { error: string; sku?: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: 'Row must be an object.' };
  }
  const input = raw as Record<string, unknown>;
  const skuHint = typeof input.sku === 'string' ? input.sku.trim() : undefined;
  const unknown = Object.keys(input).filter((k) => !IMPORT_FIELDS.has(k));
  if (unknown.length > 0) {
    return { error: `Unknown field(s): ${unknown.join(', ')}.`, sku: skuHint };
  }
  const problems: string[] = [];

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > 120) {
    problems.push('name is required (2-120 characters)');
  }
  const sku = skuHint ?? '';
  if (sku.length < 2 || sku.length > 64 || !SKU_PATTERN.test(sku)) {
    problems.push(SKU_MESSAGE);
  }
  const unitPrice = input.unitPrice;
  if (
    typeof unitPrice !== 'number' ||
    !Number.isFinite(unitPrice) ||
    unitPrice < 0 ||
    unitPrice > MAX_UNIT_PRICE ||
    Math.abs(unitPrice * 100 - Math.round(unitPrice * 100)) > 1e-9
  ) {
    problems.push('unitPrice must be a number >= 0 with at most 2 decimals');
  }
  const checkInt = (value: unknown, field: string): number | undefined => {
    if (value === undefined || value === null) return undefined;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_STOCK
    ) {
      problems.push(`${field} must be an integer between 0 and ${MAX_STOCK}`);
      return undefined;
    }
    return value;
  };
  const initialStock = checkInt(input.initialStock, 'initialStock');
  const reorderLevel = checkInt(input.reorderLevel, 'reorderLevel');

  let categoryName: string | undefined;
  if (input.categoryName !== undefined && input.categoryName !== null) {
    if (
      typeof input.categoryName !== 'string' ||
      input.categoryName.trim().length < 2 ||
      input.categoryName.trim().length > 80
    ) {
      problems.push('categoryName must be 2-80 characters');
    } else {
      categoryName = input.categoryName.trim();
    }
  }

  let costPrice: number | undefined;
  if (input.costPrice !== undefined && input.costPrice !== null) {
    if (
      typeof input.costPrice !== 'number' ||
      !Number.isFinite(input.costPrice) ||
      input.costPrice < 0 ||
      input.costPrice > MAX_UNIT_PRICE ||
      Math.abs(input.costPrice * 100 - Math.round(input.costPrice * 100)) > 1e-9
    ) {
      problems.push('costPrice must be a number >= 0 with at most 2 decimals');
    } else {
      costPrice = input.costPrice;
    }
  }
  let taxRate: number | undefined;
  if (input.taxRate !== undefined && input.taxRate !== null) {
    if (
      typeof input.taxRate !== 'number' ||
      !(TAX_RATES as readonly number[]).includes(input.taxRate)
    ) {
      problems.push(`taxRate must be one of ${TAX_RATES.join(', ')}`);
    } else {
      taxRate = input.taxRate;
    }
  }

  let trackLots: boolean | undefined;
  if (input.trackLots !== undefined && input.trackLots !== null) {
    // CSV parsers may deliver "true"/"false" strings.
    if (typeof input.trackLots === 'boolean') trackLots = input.trackLots;
    else if (input.trackLots === 'true') trackLots = true;
    else if (input.trackLots === 'false') trackLots = false;
    else problems.push('trackLots must be a boolean');
  }
  let lotNumber: string | undefined;
  if (input.lotNumber !== undefined && input.lotNumber !== null && input.lotNumber !== '') {
    if (
      typeof input.lotNumber !== 'string' ||
      input.lotNumber.trim().length < 1 ||
      input.lotNumber.trim().length > 64
    ) {
      problems.push('lotNumber must be 1-64 characters');
    } else {
      lotNumber = input.lotNumber.trim();
    }
  }
  let expiryDate: string | undefined;
  if (input.expiryDate !== undefined && input.expiryDate !== null && input.expiryDate !== '') {
    if (
      typeof input.expiryDate !== 'string' ||
      Number.isNaN(new Date(input.expiryDate).getTime())
    ) {
      problems.push('expiryDate must be an ISO date');
    } else {
      expiryDate = input.expiryDate;
    }
  }
  if ((lotNumber || expiryDate) && trackLots === false) {
    problems.push('lotNumber/expiryDate require trackLots to be true');
  }

  if (problems.length > 0) {
    return { error: problems.join('; ') + '.', sku: skuHint || undefined };
  }
  return {
    row: {
      name,
      sku,
      unitPrice: unitPrice as number,
      initialStock,
      reorderLevel,
      categoryName,
      costPrice,
      taxRate,
      // A lot column implies lot tracking unless explicitly disabled
      // (explicit false + lot columns is rejected above).
      trackLots: trackLots ?? Boolean(lotNumber || expiryDate),
      lotNumber,
      expiryDate,
    },
  };
}
