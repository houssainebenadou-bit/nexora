import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { trim, trimLower } from '../common/common';
import { MAX_UNIT_PRICE } from '../products/products.dto';

export const CONTRACT_TYPES = ['CDI', 'CDD', 'STAGE', 'FREELANCE'] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LEAVE', 'SICK'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const LEAVE_TYPES = ['ANNUAL', 'SICK', 'UNPAID', 'OTHER'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

/** Employee document uploads: base64 JSON, 2 MB decoded cap. */
export const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
] as const;
export type DocumentMimeType = (typeof DOCUMENT_MIME_TYPES)[number];
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
/** Base64 expands by 4/3; cap the string a little above 2 MB decoded. */
export const MAX_DOCUMENT_BASE64_LENGTH =
  Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 + 4;

export class CreateEmployeeDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName!: string;

  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName!: string;

  @trimLower()
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  phone?: string;

  /** Moroccan national id (CIN). */
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  cin?: string;

  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  position!: string;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  department?: string;

  @IsOptional()
  @IsIn(CONTRACT_TYPES)
  contractType?: ContractType;

  @IsDateString()
  hireDate!: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  /** Monthly gross base salary (MAD), at most 2 decimals. 0 allowed (stage). */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  baseSalary!: number;

  /** Dependents for the IR family allowance (allowance capped at 6). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  dependents?: number;
}

export class UpdateEmployeeDto {
  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName?: string;

  /** Absent = unchanged, null = clear. */
  @trimLower()
  @ValidateIf((dto: UpdateEmployeeDto) => dto.email !== undefined && dto.email !== null)
  @IsEmail()
  @MaxLength(160)
  email?: string | null;

  @trim()
  @ValidateIf((dto: UpdateEmployeeDto) => dto.phone !== undefined && dto.phone !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  phone?: string | null;

  @trim()
  @ValidateIf((dto: UpdateEmployeeDto) => dto.cin !== undefined && dto.cin !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  cin?: string | null;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  position?: string;

  @trim()
  @ValidateIf(
    (dto: UpdateEmployeeDto) => dto.department !== undefined && dto.department !== null,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  department?: string | null;

  @IsOptional()
  @IsIn(CONTRACT_TYPES)
  contractType?: ContractType;

  @IsOptional()
  @IsDateString()
  hireDate?: string;

  @ValidateIf((dto: UpdateEmployeeDto) => dto.endDate !== undefined && dto.endDate !== null)
  @IsDateString()
  endDate?: string | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  baseSalary?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  dependents?: number;
}

export class ListEmployeesDto {
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  /** 'true' includes archived employees (pattern used across the API). */
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

export class UpsertAttendanceDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeId!: string;

  /** Date-only semantics: stored at UTC midnight. */
  @IsDateString()
  date!: string;

  @IsIn(ATTENDANCE_STATUSES)
  status!: AttendanceStatus;

  @trim()
  @ValidateIf((dto: UpsertAttendanceDto) => dto.note !== undefined && dto.note !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class ListAttendanceDto {
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeId?: string;
}

export class CreateLeaveRequestDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeId!: string;

  @IsOptional()
  @IsIn(LEAVE_TYPES)
  type?: LeaveType;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ListLeaveRequestsDto {
  @IsOptional()
  @IsIn(LEAVE_STATUSES)
  status?: LeaveStatus;

  @trim()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeId?: string;
}

export class CreatePayrollRunDto {
  @IsInt()
  @Min(2000)
  @Max(2100)
  periodYear!: number;

  @IsInt()
  @Min(1)
  @Max(12)
  periodMonth!: number;
}

export class PayslipPdfDto {
  @IsOptional()
  @IsIn(['fr', 'en'])
  locale?: 'fr' | 'en';
}

export class UploadDocumentDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsIn(DOCUMENT_MIME_TYPES)
  mimeType!: DocumentMimeType;

  /**
   * Base64-encoded file content (no data: prefix). Decoded size is
   * capped at 2 MB in the service; the string length cap here rejects
   * oversized payloads before decoding.
   */
  @IsString()
  @MinLength(4)
  @MaxLength(MAX_DOCUMENT_BASE64_LENGTH)
  dataBase64!: string;
}
