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
import { trim } from './common';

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

export class ListOrdersDto {
  @IsOptional()
  @IsIn(['CONFIRMED', 'CANCELLED'])
  status?: 'CONFIRMED' | 'CANCELLED';
}
