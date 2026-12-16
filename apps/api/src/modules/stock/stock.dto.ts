import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { trim } from '../common/common';
import { MAX_STOCK } from '../products/products.dto';

export class TransferStockDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  productId!: string;

  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  fromWarehouseId!: string;

  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  toWarehouseId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_STOCK)
  quantity!: number;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  reason?: string;
}

export class CountLineDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  productId!: string;

  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  countedQty!: number;
}

export class StockCountDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CountLineDto)
  lines!: CountLineDto[];

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  reason?: string;
}
