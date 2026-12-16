import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim } from '../common/common';

export class CreateWarehouseDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateWarehouseDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  /** Absent = unchanged, null = clear. */
  @trim()
  @ValidateIf((dto: UpdateWarehouseDto) => dto.code !== undefined && dto.code !== null)
  @IsString()
  @MaxLength(32)
  code?: string | null;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
