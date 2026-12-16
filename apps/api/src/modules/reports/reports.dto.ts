import { IsDateString, IsIn, IsOptional } from 'class-validator';

export class MarginReportDto {
  /** Preset window in days; ignored when from/to are given. */
  @IsOptional()
  @IsIn(['7', '30', '90'])
  days?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
