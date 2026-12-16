import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQuery, trim } from '../common/common';

export const DELIVERY_NOTE_STATUSES = [
  'PREPARED',
  'DELIVERED',
  'CANCELLED',
] as const;
export type DeliveryNoteStatus = (typeof DELIVERY_NOTE_STATUSES)[number];

export class CreateDeliveryNoteDto {
  /** Defaults to the order's customer name. */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  recipientName?: string;

  /** Defaults to the customer's address. */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  deliveryAddress?: string;

  /** Planned delivery date (ISO). */
  @IsOptional()
  @IsDateString()
  deliveryDate?: string;

  /** Defaults to the order's fulfilment warehouse. */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  warehouseId?: string;
}

export class DeliverDeliveryNoteDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  receivedBy!: string;
}

export class ListDeliveryNotesDto extends PaginationQuery {
  @IsOptional()
  @IsIn(DELIVERY_NOTE_STATUSES)
  status?: DeliveryNoteStatus;
}

export class DeliveryNotePdfDto {
  @IsOptional()
  @IsIn(['fr', 'en'])
  locale?: 'fr' | 'en';
}
