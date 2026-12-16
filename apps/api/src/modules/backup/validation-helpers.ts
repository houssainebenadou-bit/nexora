/** Field-level validators and shared types for backup import
 * validation (split from backup.service.ts). */
import { BadRequestException } from '@nestjs/common';

export const BACKUP_SCHEMA_VERSION = 1;
export const MAX_TOTAL_ROWS = 20_000;
export const MAX_ARRAY_ROWS = 20_000;

export type Row = Record<string, unknown>;

export const COLLECTIONS = [
  'categories',
  'warehouses',
  'products',
  'stockLevels',
  'movements',
  'customers',
  'orders',
  'suppliers',
  'purchaseOrders',
  'invoices',
  'deliveryNotes',
  'customerReturns',
  'lots',
  'expenses',
  'purchaseReceipts',
  'promoCodes',
  'employees',
  'attendance',
  'leaveRequests',
  'payrollRuns',
  'payslips',
  'employeeDocuments',
  'notifications',
  'auditEvents',
] as const;

export function fail(reason: string): never {
  throw new BadRequestException(`Invalid backup: ${reason}`);
}

export function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function reqString(row: Row, field: string, ctx: string, max = 255): string {
  const value = row[field];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    fail(`${ctx}.${field} must be a non-empty string (max ${max} chars)`);
  }
  return value as string;
}

export function optString(row: Row, field: string, ctx: string, max = 255): string | null {
  const value = row[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    fail(`${ctx}.${field} must be a string (max ${max} chars) or null`);
  }
  return value;
}

export function reqInt(
  row: Row,
  field: string,
  ctx: string,
  min: number,
  max: number,
): number {
  const value = row[field];
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(`${ctx}.${field} must be an integer between ${min} and ${max}`);
  }
  return value as number;
}

export function optInt(
  row: Row,
  field: string,
  ctx: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (row[field] === undefined || row[field] === null) return fallback;
  return reqInt(row, field, ctx, min, max);
}

/** Money as number or numeric string, >= 0, at most 2 decimals. */
export function reqMoney(row: Row, field: string, ctx: string): string {
  const value = row[field];
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : NaN;
  if (
    !Number.isFinite(n) ||
    n < 0 ||
    n > 9_999_999_999.99 ||
    Math.abs(n * 100 - Math.round(n * 100)) > 1e-6
  ) {
    fail(`${ctx}.${field} must be a money amount >= 0 with at most 2 decimals`);
  }
  return n.toFixed(2);
}

/** Optional money: absent/null in older backups means the default. */
export function optMoney(row: Row, field: string, ctx: string, fallback = '0.00'): string {
  if (row[field] === undefined || row[field] === null) return fallback;
  return reqMoney(row, field, ctx);
}

export function optMoneyOrNull(row: Row, field: string, ctx: string): string | null {
  if (row[field] === undefined || row[field] === null) return null;
  return reqMoney(row, field, ctx);
}

/** Percent discount (customer pricing / PERCENT promo): 0-90, 2 decimals. */
export function optPercent(row: Row, field: string, ctx: string): string {
  const value = optMoney(row, field, ctx);
  if (Number(value) > 90) fail(`${ctx}.${field} must be at most 90`);
  return value;
}

export function optIntOrNull(
  row: Row,
  field: string,
  ctx: string,
  min: number,
  max: number,
): number | null {
  if (row[field] === undefined || row[field] === null) return null;
  return reqInt(row, field, ctx, min, max);
}

export function optBool(row: Row, field: string, ctx: string, fallback: boolean): boolean {
  const value = row[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail(`${ctx}.${field} must be a boolean`);
  return value;
}

export function optDate(row: Row, field: string, ctx: string): Date | null {
  const value = row[field];
  if (value === undefined || value === null) return null;
  const date = new Date(value as string);
  if (typeof value !== 'string' || Number.isNaN(date.getTime())) {
    fail(`${ctx}.${field} must be an ISO date string or null`);
  }
  return date;
}

export function reqDate(row: Row, field: string, ctx: string): Date {
  const date = optDate(row, field, ctx);
  if (!date) fail(`${ctx}.${field} is required`);
  return date as Date;
}

export function reqEnum<T extends string>(
  row: Row,
  field: string,
  ctx: string,
  allowed: readonly T[],
  fallback?: T,
): T {
  const value = row[field];
  if ((value === undefined || value === null) && fallback) return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(`${ctx}.${field} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

export function rowsOf(backup: Row, name: string): Row[] {
  const value = backup[name];
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(`${name} must be an array`);
  if (value.length > MAX_ARRAY_ROWS) {
    fail(`${name} has too many rows (max ${MAX_ARRAY_ROWS})`);
  }
  value.forEach((row, i) => {
    if (!isRow(row)) fail(`${name}[${i}] must be an object`);
  });
  return value as Row[];
}

export function idSet(rows: Row[], name: string): Set<string> {
  const ids = new Set<string>();
  rows.forEach((row, i) => {
    const id = reqString(row, 'id', `${name}[${i}]`, 128);
    if (ids.has(id)) fail(`${name} contains duplicate id "${id}"`);
    ids.add(id);
  });
  return ids;
}

export function assertRef(
  ids: Set<string>,
  value: string | null,
  ctx: string,
  target: string,
) {
  if (value !== null && !ids.has(value)) {
    fail(`${ctx} references unknown ${target} "${value}"`);
  }
}

/**
 * Full structural validation of a backup BEFORE anything is created.
 * Returns the normalized collections; throws 400 with the reason.
 */

/** Shared state threaded through the validate-* phase functions. */
export interface BackupValidationContext {
  data: Record<(typeof COLLECTIONS)[number], Row[]>;
  categoryIds: Set<string>;
  warehouseIds: Set<string>;
  productIds: Set<string>;
  customerIds: Set<string>;
  orderIds: Set<string>;
  supplierIds: Set<string>;
  purchaseOrderIds: Set<string>;
  invoiceIds: Set<string>;
  promoCodeIds: Set<string>;
  employeeIds: Set<string>;
  payrollRunIds: Set<string>;
}
