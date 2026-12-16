import { IsString, MaxLength, MinLength } from 'class-validator';
import { trim } from '../common/common';

export class CreateCategoryDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;
}

export class UpdateCategoryDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;
}
