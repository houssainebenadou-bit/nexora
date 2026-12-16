import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQuery, trim } from '../common/common';

export const INVOICE_STATUSES = ['ISSUED', 'PAID', 'CANCELLED'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export class CreateInvoiceDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  orderId!: string;

  /** ISO date/datetime; defaults to issuedAt + 30 days. */
  @IsOptional()
  @IsDateString()
  dueDate?: string;
}

export class ListInvoicesDto extends PaginationQuery {
  @IsOptional()
  @IsIn(INVOICE_STATUSES)
  status?: InvoiceStatus;
}

export class InvoicePdfDto {
  @IsOptional()
  @IsIn(['fr', 'en'])
  locale?: 'fr' | 'en';
}
