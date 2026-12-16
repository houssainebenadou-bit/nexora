import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQuery, trim } from '../common/common';

export class OrderItemDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  productId!: string;

  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity!: number;
}

export class CreateOrderDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  customerId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items!: OrderItemDto[];

  /**
   * Optional promo code (case-insensitive). When present it must be
   * usable or the order is rejected (400 with a PROMO_* code); it
   * replaces the customer's standing discountPercent (no stacking).
   * Absent/empty = customer pricing applies if configured.
   */
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  promoCode?: string;

  /** Fulfilment warehouse (default warehouse if absent). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;

  /** Client-generated key (e.g. a UUID); replaying it returns the
   *  original order instead of creating a duplicate. */
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ListOrdersDto extends PaginationQuery {
  @IsOptional()
  @IsIn(['CONFIRMED', 'CANCELLED'])
  status?: 'CONFIRMED' | 'CANCELLED';
}
