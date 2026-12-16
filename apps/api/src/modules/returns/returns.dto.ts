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

export const CUSTOMER_RETURN_STATUSES = ['CONFIRMED', 'CANCELLED'] as const;
export type CustomerReturnStatus = (typeof CUSTOMER_RETURN_STATUSES)[number];

export const RETURN_CONDITIONS = ['RESELLABLE', 'DAMAGED'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export class CustomerReturnItemDto {
  /**
   * Order line being returned (SalesOrderItem id, as exposed on
   * GET /orders items). Preferred identifier; `productId` below is
   * accepted as a fallback when it matches exactly one order line.
   * At least one of the two is required (checked in the service).
   */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  orderItemId?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  productId?: string;

  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity!: number;

  /** Defaults to RESELLABLE (restocked). DAMAGED is written off. */
  @IsOptional()
  @IsIn(RETURN_CONDITIONS)
  condition?: ReturnCondition;
}

export class CreateCustomerReturnDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  orderId!: string;

  /** Restock warehouse; defaults to the order's fulfilment warehouse. */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CustomerReturnItemDto)
  items!: CustomerReturnItemDto[];
}

export class ListCustomerReturnsDto extends PaginationQuery {
  @IsOptional()
  @IsIn(CUSTOMER_RETURN_STATUSES)
  status?: CustomerReturnStatus;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  orderId?: string;
}

export class CustomerReturnPdfDto {
  /** `lang` is the documented parameter; `locale` is accepted as an
   *  alias for consistency with invoices/delivery-notes. */
  @IsOptional()
  @IsIn(['fr', 'en'])
  lang?: 'fr' | 'en';

  @IsOptional()
  @IsIn(['fr', 'en'])
  locale?: 'fr' | 'en';
}
