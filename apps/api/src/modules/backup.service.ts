import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { AuthContext, moneyString, slugify } from './common';
import { TAX_RATES } from './products.dto';

export const BACKUP_SCHEMA_VERSION = 1;
const MAX_TOTAL_ROWS = 20_000;
const MAX_ARRAY_ROWS = 20_000;

type Row = Record<string, unknown>;

const COLLECTIONS = [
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

function fail(reason: string): never {
  throw new BadRequestException(`Invalid backup: ${reason}`);
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reqString(row: Row, field: string, ctx: string, max = 255): string {
  const value = row[field];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    fail(`${ctx}.${field} must be a non-empty string (max ${max} chars)`);
  }
  return value as string;
}

function optString(row: Row, field: string, ctx: string, max = 255): string | null {
  const value = row[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    fail(`${ctx}.${field} must be a string (max ${max} chars) or null`);
  }
  return value;
}

function reqInt(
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

function optInt(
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
function reqMoney(row: Row, field: string, ctx: string): string {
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
function optMoney(row: Row, field: string, ctx: string, fallback = '0.00'): string {
  if (row[field] === undefined || row[field] === null) return fallback;
  return reqMoney(row, field, ctx);
}

function optMoneyOrNull(row: Row, field: string, ctx: string): string | null {
  if (row[field] === undefined || row[field] === null) return null;
  return reqMoney(row, field, ctx);
}

/** Percent discount (customer pricing / PERCENT promo): 0-90, 2 decimals. */
function optPercent(row: Row, field: string, ctx: string): string {
  const value = optMoney(row, field, ctx);
  if (Number(value) > 90) fail(`${ctx}.${field} must be at most 90`);
  return value;
}

function optIntOrNull(
  row: Row,
  field: string,
  ctx: string,
  min: number,
  max: number,
): number | null {
  if (row[field] === undefined || row[field] === null) return null;
  return reqInt(row, field, ctx, min, max);
}

function optBool(row: Row, field: string, ctx: string, fallback: boolean): boolean {
  const value = row[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail(`${ctx}.${field} must be a boolean`);
  return value;
}

function optDate(row: Row, field: string, ctx: string): Date | null {
  const value = row[field];
  if (value === undefined || value === null) return null;
  const date = new Date(value as string);
  if (typeof value !== 'string' || Number.isNaN(date.getTime())) {
    fail(`${ctx}.${field} must be an ISO date string or null`);
  }
  return date;
}

function reqDate(row: Row, field: string, ctx: string): Date {
  const date = optDate(row, field, ctx);
  if (!date) fail(`${ctx}.${field} is required`);
  return date as Date;
}

function reqEnum<T extends string>(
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

function rowsOf(backup: Row, name: string): Row[] {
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

function idSet(rows: Row[], name: string): Set<string> {
  const ids = new Set<string>();
  rows.forEach((row, i) => {
    const id = reqString(row, 'id', `${name}[${i}]`, 128);
    if (ids.has(id)) fail(`${name} contains duplicate id "${id}"`);
    ids.add(id);
  });
  return ids;
}

function assertRef(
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
export function validateBackup(backup: unknown) {
  if (!isRow(backup)) fail('backup must be an object');
  if (backup.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    fail(`schemaVersion must be ${BACKUP_SCHEMA_VERSION}`);
  }
  if (!isRow(backup.organization)) fail('organization is required');
  const org = backup.organization;
  const organization = {
    name: reqString(org, 'name', 'organization', 120),
    legalName: optString(org, 'legalName', 'organization', 160),
    ice: optString(org, 'ice', 'organization', 15),
    taxId: optString(org, 'taxId', 'organization', 32),
    rc: optString(org, 'rc', 'organization', 64),
    address: optString(org, 'address', 'organization', 255),
    phone: optString(org, 'phone', 'organization', 32),
  };
  if (organization.ice && !/^\d{15}$/.test(organization.ice)) {
    fail('organization.ice must be exactly 15 digits');
  }

  const data = Object.fromEntries(
    COLLECTIONS.map((name) => [name, rowsOf(backup, name)]),
  ) as Record<(typeof COLLECTIONS)[number], Row[]>;

  // Row cap includes nested order/purchase items.
  let totalRows = 0;
  for (const name of COLLECTIONS) {
    totalRows += data[name].length;
    for (const row of data[name]) {
      if (Array.isArray(row.items)) totalRows += row.items.length;
    }
  }
  if (totalRows > MAX_TOTAL_ROWS) {
    fail(`too many rows (${totalRows}, max ${MAX_TOTAL_ROWS})`);
  }

  const categoryIds = idSet(data.categories, 'categories');
  const warehouseIds = idSet(data.warehouses, 'warehouses');
  const productIds = idSet(data.products, 'products');
  idSet(data.stockLevels, 'stockLevels');
  idSet(data.movements, 'movements');
  const customerIds = idSet(data.customers, 'customers');
  const orderIds = idSet(data.orders, 'orders');
  const supplierIds = idSet(data.suppliers, 'suppliers');
  const purchaseOrderIds = idSet(data.purchaseOrders, 'purchaseOrders');
  const invoiceIds = idSet(data.invoices, 'invoices');
  idSet(data.deliveryNotes, 'deliveryNotes');
  idSet(data.customerReturns, 'customerReturns');
  idSet(data.lots, 'lots');
  idSet(data.expenses, 'expenses');
  idSet(data.purchaseReceipts, 'purchaseReceipts');
  const promoCodeIds = idSet(data.promoCodes, 'promoCodes');
  const employeeIds = idSet(data.employees, 'employees');
  idSet(data.attendance, 'attendance');
  idSet(data.leaveRequests, 'leaveRequests');
  const payrollRunIds = idSet(data.payrollRuns, 'payrollRuns');
  idSet(data.payslips, 'payslips');
  idSet(data.employeeDocuments, 'employeeDocuments');
  idSet(data.notifications, 'notifications');
  idSet(data.auditEvents, 'auditEvents');

  const unique = (values: string[], ctx: string) => {
    const seen = new Set<string>();
    for (const value of values) {
      const key = value.toLowerCase();
      if (seen.has(key)) fail(`${ctx} contains duplicate "${value}"`);
      seen.add(key);
    }
  };
  unique(
    data.categories.map((r, i) => reqString(r, 'name', `categories[${i}]`, 80)),
    'categories.name',
  );
  unique(
    data.warehouses.map((r, i) => reqString(r, 'name', `warehouses[${i}]`, 80)),
    'warehouses.name',
  );
  unique(
    data.products.map((r, i) => reqString(r, 'sku', `products[${i}]`, 64)),
    'products.sku',
  );
  unique(
    data.orders.map((r, i) =>
      reqString(r, 'idempotencyKey', `orders[${i}]`, 128),
    ),
    'orders.idempotencyKey',
  );
  unique(
    data.invoices.map((r, i) => reqString(r, 'number', `invoices[${i}]`, 40)),
    'invoices.number',
  );
  unique(
    data.notifications.map((r, i) =>
      reqString(r, 'dedupeKey', `notifications[${i}]`, 200),
    ),
    'notifications.dedupeKey',
  );
  unique(
    data.deliveryNotes.map((r, i) =>
      reqString(r, 'number', `deliveryNotes[${i}]`, 40),
    ),
    'deliveryNotes.number',
  );
  unique(
    data.deliveryNotes.map((r, i) =>
      reqString(r, 'orderId', `deliveryNotes[${i}]`, 128),
    ),
    'deliveryNotes.orderId',
  );
  unique(
    data.customerReturns.map((r, i) =>
      reqString(r, 'number', `customerReturns[${i}]`, 40),
    ),
    'customerReturns.number',
  );
  unique(
    data.promoCodes.map((r, i) => reqString(r, 'code', `promoCodes[${i}]`, 64)),
    'promoCodes.code',
  );
  unique(
    data.attendance.map(
      (r, i) =>
        `${reqString(r, 'employeeId', `attendance[${i}]`, 128)}@${reqDate(r, 'date', `attendance[${i}]`).toISOString()}`,
    ),
    'attendance.employeeId+date',
  );
  unique(
    data.payrollRuns.map(
      (r, i) =>
        `${reqInt(r, 'periodYear', `payrollRuns[${i}]`, 2000, 2100)}-${reqInt(r, 'periodMonth', `payrollRuns[${i}]`, 1, 12)}`,
    ),
    'payrollRuns.period',
  );
  unique(
    data.payslips.map(
      (r, i) =>
        `${reqString(r, 'payrollRunId', `payslips[${i}]`, 128)}@${reqString(r, 'employeeId', `payslips[${i}]`, 128)}`,
    ),
    'payslips.payrollRunId+employeeId',
  );

  data.products.forEach((row, i) => {
    const ctx = `products[${i}]`;
    reqString(row, 'name', ctx, 120);
    reqMoney(row, 'unitPrice', ctx);
    if (row.costPrice !== undefined) reqMoney(row, 'costPrice', ctx);
    const taxRate = optInt(row, 'taxRate', ctx, 0, 100, 20);
    if (!(TAX_RATES as readonly number[]).includes(taxRate)) {
      fail(`${ctx}.taxRate must be one of ${TAX_RATES.join(', ')}`);
    }
    reqInt(row, 'stock', ctx, 0, 1_000_000);
    optInt(row, 'reorderLevel', ctx, 0, 1_000_000, 5);
    assertRef(categoryIds, optString(row, 'categoryId', ctx, 128), ctx, 'category');
    optDate(row, 'archivedAt', ctx);
    if (
      row.trackLots !== undefined &&
      row.trackLots !== null &&
      typeof row.trackLots !== 'boolean'
    ) {
      fail(`${ctx}.trackLots must be a boolean`);
    }
  });

  // Warehouse invariant: levels, when present for a product, must sum
  // to its cached stock. Products without levels get one created in
  // the default warehouse at import time.
  const levelSums = new Map<string, number>();
  const levelPairs = new Set<string>();
  data.stockLevels.forEach((row, i) => {
    const ctx = `stockLevels[${i}]`;
    const productId = reqString(row, 'productId', ctx, 128);
    const warehouseId = reqString(row, 'warehouseId', ctx, 128);
    assertRef(productIds, productId, ctx, 'product');
    assertRef(warehouseIds, warehouseId, ctx, 'warehouse');
    const pair = `${productId}@${warehouseId}`;
    if (levelPairs.has(pair)) fail(`${ctx} duplicates a product/warehouse level`);
    levelPairs.add(pair);
    const quantity = reqInt(row, 'quantity', ctx, 0, 1_000_000);
    levelSums.set(productId, (levelSums.get(productId) ?? 0) + quantity);
  });
  for (const product of data.products) {
    const sum = levelSums.get(product.id as string);
    if (sum !== undefined && sum !== product.stock) {
      fail(
        `stockLevels for product "${product.sku}" sum to ${sum}, not its stock ${product.stock}`,
      );
    }
  }

  data.movements.forEach((row, i) => {
    const ctx = `movements[${i}]`;
    assertRef(productIds, reqString(row, 'productId', ctx, 128), ctx, 'product');
    assertRef(
      warehouseIds,
      optString(row, 'warehouseId', ctx, 128),
      ctx,
      'warehouse',
    );
    reqInt(row, 'quantity', ctx, -1_000_000, 1_000_000);
    reqString(row, 'reason', ctx, 255);
    optString(row, 'transferGroupId', ctx, 128);
    optDate(row, 'createdAt', ctx);
  });

  data.customers.forEach((row, i) => {
    const ctx = `customers[${i}]`;
    reqString(row, 'name', ctx, 120);
    optString(row, 'email', ctx, 254);
    optString(row, 'phone', ctx, 32);
    optString(row, 'address', ctx, 255);
    // Customer 360 notes; absent in pre-item-16 backups (= null).
    optString(row, 'notes', ctx, 5000);
    // Standing discount; absent in pre-v0.6 backups (= 0).
    optPercent(row, 'discountPercent', ctx);
    optDate(row, 'archivedAt', ctx);
  });
  data.suppliers.forEach((row, i) => {
    const ctx = `suppliers[${i}]`;
    reqString(row, 'name', ctx, 120);
    optString(row, 'email', ctx, 254);
    optString(row, 'phone', ctx, 32);
    optString(row, 'address', ctx, 255);
    const ice = optString(row, 'ice', ctx, 15);
    if (ice && !/^\d{15}$/.test(ice)) fail(`${ctx}.ice must be exactly 15 digits`);
    optDate(row, 'archivedAt', ctx);
  });
  data.warehouses.forEach((row, i) => {
    optString(row, 'code', `warehouses[${i}]`, 32);
    optDate(row, 'archivedAt', `warehouses[${i}]`);
  });

  const itemIds = new Set<string>();
  const orderItemById = new Map<string, Row>();
  const validateItems = (
    row: Row,
    ctx: string,
    moneyField: string,
    withReceived: boolean,
  ) => {
    if (!Array.isArray(row.items) || row.items.length === 0) {
      fail(`${ctx}.items must be a non-empty array`);
    }
    (row.items as unknown[]).forEach((item, j) => {
      if (!isRow(item)) fail(`${ctx}.items[${j}] must be an object`);
      const ictx = `${ctx}.items[${j}]`;
      if (item.id !== undefined && item.id !== null) {
        const itemId = reqString(item, 'id', ictx, 128);
        if (itemIds.has(itemId)) fail(`${ictx} duplicates item id "${itemId}"`);
        itemIds.add(itemId);
        if (moneyField === 'unitPrice') orderItemById.set(itemId, item);
      }
      assertRef(productIds, reqString(item, 'productId', ictx, 128), ictx, 'product');
      reqString(item, 'productName', ictx, 120);
      reqString(item, 'sku', ictx, 64);
      const quantity = reqInt(item, 'quantity', ictx, 1, 1_000_000);
      reqMoney(item, moneyField, ictx);
      if (item.costPrice !== undefined) reqMoney(item, 'costPrice', ictx);
      reqMoney(item, 'lineTotal', ictx);
      if (withReceived) {
        const received = optInt(item, 'receivedQty', ictx, 0, 1_000_000, 0);
        if (received > quantity) {
          fail(`${ictx}.receivedQty exceeds quantity`);
        }
      }
      if (item.lotAllocations !== undefined && item.lotAllocations !== null) {
        if (!Array.isArray(item.lotAllocations)) {
          fail(`${ictx}.lotAllocations must be an array or null`);
        }
        let allocated = 0;
        (item.lotAllocations as unknown[]).forEach((allocation, k) => {
          if (!isRow(allocation)) {
            fail(`${ictx}.lotAllocations[${k}] must be an object`);
          }
          const actx = `${ictx}.lotAllocations[${k}]`;
          optString(allocation, 'lotId', actx, 128);
          reqString(allocation, 'lotNumber', actx, 64);
          optDate(allocation, 'expiryDate', actx);
          allocated += reqInt(allocation, 'quantity', actx, 1, 1_000_000);
        });
        if (allocated > quantity) {
          fail(`${ictx}.lotAllocations exceed quantity`);
        }
      }
    });
  };

  data.orders.forEach((row, i) => {
    const ctx = `orders[${i}]`;
    assertRef(customerIds, reqString(row, 'customerId', ctx, 128), ctx, 'customer');
    reqString(row, 'customerName', ctx, 120);
    assertRef(
      warehouseIds,
      optString(row, 'warehouseId', ctx, 128),
      ctx,
      'warehouse',
    );
    reqEnum(row, 'status', ctx, ['CONFIRMED', 'CANCELLED'] as const, 'CONFIRMED');
    reqMoney(row, 'total', ctx);
    // Discount snapshot; absent in pre-v0.6 backups (= 0 / null).
    optMoney(row, 'discountTotal', ctx);
    optString(row, 'discountLabel', ctx, 160);
    assertRef(promoCodeIds, optString(row, 'promoCodeId', ctx, 128), ctx, 'promoCode');
    optDate(row, 'createdAt', ctx);
    validateItems(row, ctx, 'unitPrice', false);
  });

  data.purchaseOrders.forEach((row, i) => {
    const ctx = `purchaseOrders[${i}]`;
    assertRef(supplierIds, reqString(row, 'supplierId', ctx, 128), ctx, 'supplier');
    reqString(row, 'supplierName', ctx, 120);
    reqEnum(
      row,
      'status',
      ctx,
      [
        'DRAFT',
        'PENDING_APPROVAL',
        'APPROVED',
        'PARTIALLY_RECEIVED',
        'RECEIVED',
        'CANCELLED',
      ] as const,
      'DRAFT',
    );
    reqMoney(row, 'total', ctx);
    optDate(row, 'createdAt', ctx);
    validateItems(row, ctx, 'unitCost', true);
  });

  data.invoices.forEach((row, i) => {
    const ctx = `invoices[${i}]`;
    assertRef(orderIds, reqString(row, 'orderId', ctx, 128), ctx, 'order');
    reqEnum(row, 'status', ctx, ['ISSUED', 'PAID', 'CANCELLED'] as const, 'ISSUED');
    reqDate(row, 'issuedAt', ctx);
    reqDate(row, 'dueDate', ctx);
    optDate(row, 'paidAt', ctx);
    reqMoney(row, 'subtotalHt', ctx);
    // Discount snapshot; absent in pre-v0.6 backups (= 0 / null).
    optMoney(row, 'discountHt', ctx);
    optString(row, 'discountLabel', ctx, 160);
    reqMoney(row, 'totalTva', ctx);
    reqMoney(row, 'totalTtc', ctx);
    if (!isRow(row.customerSnapshot)) fail(`${ctx}.customerSnapshot must be an object`);
    if (!isRow(row.orgSnapshot)) fail(`${ctx}.orgSnapshot must be an object`);
    if (!Array.isArray(row.lines)) fail(`${ctx}.lines must be an array`);
  });

  data.deliveryNotes.forEach((row, i) => {
    const ctx = `deliveryNotes[${i}]`;
    assertRef(orderIds, reqString(row, 'orderId', ctx, 128), ctx, 'order');
    reqEnum(
      row,
      'status',
      ctx,
      ['PREPARED', 'DELIVERED', 'CANCELLED'] as const,
      'PREPARED',
    );
    assertRef(
      warehouseIds,
      optString(row, 'warehouseId', ctx, 128),
      ctx,
      'warehouse',
    );
    optString(row, 'warehouseName', ctx, 80);
    reqString(row, 'customerName', ctx, 120);
    reqString(row, 'recipientName', ctx, 120);
    optString(row, 'deliveryAddress', ctx, 255);
    optDate(row, 'deliveryDate', ctx);
    optDate(row, 'deliveredAt', ctx);
    optString(row, 'receivedBy', ctx, 120);
    if (!Array.isArray(row.items) || row.items.length === 0) {
      fail(`${ctx}.items must be a non-empty array`);
    }
    (row.items as unknown[]).forEach((item, j) => {
      if (!isRow(item)) fail(`${ctx}.items[${j}] must be an object`);
      const ictx = `${ctx}.items[${j}]`;
      assertRef(productIds, reqString(item, 'productId', ictx, 128), ictx, 'product');
      reqString(item, 'productName', ictx, 120);
      reqString(item, 'sku', ictx, 64);
      reqInt(item, 'quantity', ictx, 1, 1_000_000);
    });
    if (!isRow(row.customerSnapshot)) fail(`${ctx}.customerSnapshot must be an object`);
    if (!isRow(row.orgSnapshot)) fail(`${ctx}.orgSnapshot must be an object`);
    optDate(row, 'createdAt', ctx);
  });

  // Customer returns: references, line money math, header totals and
  // the returnable-quantity cap (CONFIRMED returns per order line
  // never exceed the sold quantity) are all reconciled.
  const confirmedReturnedByOrderItem = new Map<string, number>();
  data.customerReturns.forEach((row, i) => {
    const ctx = `customerReturns[${i}]`;
    assertRef(orderIds, reqString(row, 'orderId', ctx, 128), ctx, 'order');
    assertRef(
      invoiceIds,
      optString(row, 'invoiceId', ctx, 128),
      ctx,
      'invoice',
    );
    assertRef(
      customerIds,
      reqString(row, 'customerId', ctx, 128),
      ctx,
      'customer',
    );
    assertRef(
      warehouseIds,
      optString(row, 'warehouseId', ctx, 128),
      ctx,
      'warehouse',
    );
    optString(row, 'warehouseName', ctx, 80);
    reqString(row, 'customerName', ctx, 120);
    const status = reqEnum(
      row,
      'status',
      ctx,
      ['CONFIRMED', 'CANCELLED'] as const,
      'CONFIRMED',
    );
    optString(row, 'reason', ctx, 500);
    const subtotalHt = reqMoney(row, 'subtotalHt', ctx);
    const totalTva = reqMoney(row, 'totalTva', ctx);
    const totalTtc = reqMoney(row, 'totalTtc', ctx);
    if (!isRow(row.customerSnapshot)) fail(`${ctx}.customerSnapshot must be an object`);
    if (!isRow(row.orgSnapshot)) fail(`${ctx}.orgSnapshot must be an object`);
    optDate(row, 'confirmedAt', ctx);
    optDate(row, 'cancelledAt', ctx);
    optDate(row, 'createdAt', ctx);
    if (!Array.isArray(row.items) || row.items.length === 0) {
      fail(`${ctx}.items must be a non-empty array`);
    }
    let htCents = 0;
    let tvaCents = 0;
    (row.items as unknown[]).forEach((item, j) => {
      if (!isRow(item)) fail(`${ctx}.items[${j}] must be an object`);
      const ictx = `${ctx}.items[${j}]`;
      if (item.id !== undefined && item.id !== null) {
        const itemId = reqString(item, 'id', ictx, 128);
        if (itemIds.has(itemId)) fail(`${ictx} duplicates item id "${itemId}"`);
        itemIds.add(itemId);
      }
      const orderItemId = optString(item, 'orderItemId', ictx, 128);
      const orderItem = orderItemId ? orderItemById.get(orderItemId) : undefined;
      if (orderItemId && !orderItem) {
        fail(`${ictx} references unknown order item "${orderItemId}"`);
      }
      const productId = reqString(item, 'productId', ictx, 128);
      assertRef(productIds, productId, ictx, 'product');
      if (orderItem && orderItem.productId !== productId) {
        fail(`${ictx}.productId does not match its order item`);
      }
      reqString(item, 'productName', ictx, 120);
      reqString(item, 'sku', ictx, 64);
      reqEnum(item, 'condition', ictx, ['RESELLABLE', 'DAMAGED'] as const, 'RESELLABLE');
      const quantity = reqInt(item, 'quantity', ictx, 1, 1_000_000);
      const unitPrice = reqMoney(item, 'unitPrice', ictx);
      if (item.costPrice !== undefined) reqMoney(item, 'costPrice', ictx);
      const taxRate = optInt(item, 'taxRate', ictx, 0, 100, 20);
      if (!(TAX_RATES as readonly number[]).includes(taxRate)) {
        fail(`${ictx}.taxRate must be one of ${TAX_RATES.join(', ')}`);
      }
      const lineHt = reqMoney(item, 'lineHt', ictx);
      const lineTva = reqMoney(item, 'lineTva', ictx);
      const lineTtc = reqMoney(item, 'lineTtc', ictx);
      const expectedHtCents = Math.round(Number(unitPrice) * 100) * quantity;
      const expectedTvaCents = Math.round((expectedHtCents * taxRate) / 100);
      if (
        Math.round(Number(lineHt) * 100) !== expectedHtCents ||
        Math.round(Number(lineTva) * 100) !== expectedTvaCents ||
        Math.round(Number(lineTtc) * 100) !== expectedHtCents + expectedTvaCents
      ) {
        fail(`${ictx} line amounts do not reconcile (quantity x unitPrice, TVA ${taxRate}%)`);
      }
      htCents += expectedHtCents;
      tvaCents += expectedTvaCents;
      if (item.lotAllocations !== undefined && item.lotAllocations !== null) {
        if (!Array.isArray(item.lotAllocations)) {
          fail(`${ictx}.lotAllocations must be an array or null`);
        }
        let allocated = 0;
        (item.lotAllocations as unknown[]).forEach((allocation, k) => {
          if (!isRow(allocation)) {
            fail(`${ictx}.lotAllocations[${k}] must be an object`);
          }
          const actx = `${ictx}.lotAllocations[${k}]`;
          optString(allocation, 'lotId', actx, 128);
          reqString(allocation, 'lotNumber', actx, 64);
          optDate(allocation, 'expiryDate', actx);
          allocated += reqInt(allocation, 'quantity', actx, 1, 1_000_000);
        });
        if (allocated > quantity) {
          fail(`${ictx}.lotAllocations exceed quantity`);
        }
      }
      if (status === 'CONFIRMED' && orderItemId && orderItem) {
        const returned =
          (confirmedReturnedByOrderItem.get(orderItemId) ?? 0) + quantity;
        if (returned > (orderItem.quantity as number)) {
          fail(
            `${ictx} returns ${returned} unit(s) of an order line that sold ${orderItem.quantity}`,
          );
        }
        confirmedReturnedByOrderItem.set(orderItemId, returned);
      }
    });
    if (
      Math.round(Number(subtotalHt) * 100) !== htCents ||
      Math.round(Number(totalTva) * 100) !== tvaCents ||
      Math.round(Number(totalTtc) * 100) !== htCents + tvaCents
    ) {
      fail(`${ctx} totals do not equal the sum of its lines`);
    }
  });

  // Lot invariant: lots only exist for trackLots products, and when
  // present their per-warehouse sums must equal the stock levels.
  // (A trackLots product without lots gets LEGACY lots at import.)
  const productById = new Map(data.products.map((row) => [row.id as string, row]));
  const levelByPair = new Map<string, number>();
  for (const level of data.stockLevels) {
    levelByPair.set(
      `${level.productId as string}@${level.warehouseId as string}`,
      level.quantity as number,
    );
  }
  const lotSumByPair = new Map<string, number>();
  data.lots.forEach((row, i) => {
    const ctx = `lots[${i}]`;
    const productId = reqString(row, 'productId', ctx, 128);
    const warehouseId = reqString(row, 'warehouseId', ctx, 128);
    assertRef(productIds, productId, ctx, 'product');
    assertRef(warehouseIds, warehouseId, ctx, 'warehouse');
    reqString(row, 'lotNumber', ctx, 64);
    optDate(row, 'expiryDate', ctx);
    const quantity = reqInt(row, 'quantity', ctx, 0, 1_000_000);
    optDate(row, 'receivedAt', ctx);
    optDate(row, 'createdAt', ctx);
    if (productById.get(productId)?.trackLots !== true) {
      fail(`${ctx} belongs to a product without trackLots`);
    }
    const pair = `${productId}@${warehouseId}`;
    lotSumByPair.set(pair, (lotSumByPair.get(pair) ?? 0) + quantity);
  });
  for (const [pair, sum] of lotSumByPair) {
    const level = levelByPair.get(pair);
    if (level === undefined) {
      fail(`lots for ${pair} have no matching stockLevel`);
    }
    if (sum !== level) {
      fail(`lots for ${pair} sum to ${sum}, not its stock level ${level}`);
    }
  }
  // Partial coverage is also a broken invariant: once a product has
  // lots, every warehouse level of it must be covered exactly.
  const productsWithLots = new Set(
    data.lots.map((row) => row.productId as string),
  );
  for (const [pair, level] of levelByPair) {
    const productId = pair.split('@')[0];
    if (productsWithLots.has(productId) && !lotSumByPair.has(pair) && level > 0) {
      fail(`lots do not cover stock level ${pair} (${level} units)`);
    }
  }

  data.expenses.forEach((row, i) => {
    const ctx = `expenses[${i}]`;
    reqEnum(row, 'category', ctx, [
      'RENT',
      'SALARIES',
      'UTILITIES',
      'TRANSPORT',
      'MARKETING',
      'TAXES',
      'OTHER',
    ] as const);
    reqString(row, 'label', ctx, 160);
    if (Number(reqMoney(row, 'amount', ctx)) <= 0) {
      fail(`${ctx}.amount must be greater than 0`);
    }
    reqDate(row, 'date', ctx);
    reqEnum(row, 'paymentMethod', ctx, ['CASH', 'BANK', 'CARD'] as const, 'CASH');
    assertRef(
      supplierIds,
      optString(row, 'supplierId', ctx, 128),
      ctx,
      'supplier',
    );
    optString(row, 'note', ctx, 500);
    optDate(row, 'createdAt', ctx);
  });

  data.purchaseReceipts.forEach((row, i) => {
    const ctx = `purchaseReceipts[${i}]`;
    assertRef(
      purchaseOrderIds,
      reqString(row, 'purchaseOrderId', ctx, 128),
      ctx,
      'purchaseOrder',
    );
    assertRef(productIds, reqString(row, 'productId', ctx, 128), ctx, 'product');
    assertRef(
      warehouseIds,
      optString(row, 'warehouseId', ctx, 128),
      ctx,
      'warehouse',
    );
    reqInt(row, 'quantity', ctx, 1, 1_000_000);
    reqMoney(row, 'unitCost', ctx);
    reqMoney(row, 'total', ctx);
    optDate(row, 'createdAt', ctx);
  });

  data.promoCodes.forEach((row, i) => {
    const ctx = `promoCodes[${i}]`;
    const type = reqEnum(row, 'type', ctx, ['PERCENT', 'FIXED'] as const, 'PERCENT');
    const value = reqMoney(row, 'value', ctx);
    if (Number(value) <= 0) fail(`${ctx}.value must be greater than 0`);
    if (type === 'PERCENT' && Number(value) > 90) {
      fail(`${ctx}.value must be at most 90 for a PERCENT promo`);
    }
    optMoneyOrNull(row, 'minSubtotalHt', ctx);
    const maxUses = optIntOrNull(row, 'maxUses', ctx, 1, 1_000_000);
    const usedCount = optInt(row, 'usedCount', ctx, 0, 1_000_000, 0);
    if (maxUses !== null && usedCount > maxUses) {
      fail(`${ctx}.usedCount exceeds maxUses`);
    }
    const validFrom = optDate(row, 'validFrom', ctx);
    const validUntil = optDate(row, 'validUntil', ctx);
    if (validFrom && validUntil && validFrom > validUntil) {
      fail(`${ctx}.validFrom is after validUntil`);
    }
    optBool(row, 'active', ctx, true);
    assertRef(customerIds, optString(row, 'customerId', ctx, 128), ctx, 'customer');
    optDate(row, 'createdAt', ctx);
  });

  data.employees.forEach((row, i) => {
    const ctx = `employees[${i}]`;
    reqString(row, 'firstName', ctx, 80);
    reqString(row, 'lastName', ctx, 80);
    optString(row, 'email', ctx, 254);
    optString(row, 'phone', ctx, 32);
    optString(row, 'cin', ctx, 32);
    reqString(row, 'position', ctx, 120);
    optString(row, 'department', ctx, 120);
    reqEnum(row, 'contractType', ctx, ['CDI', 'CDD', 'STAGE', 'FREELANCE'] as const, 'CDI');
    const hireDate = reqDate(row, 'hireDate', ctx);
    const endDate = optDate(row, 'endDate', ctx);
    if (endDate && endDate < hireDate) fail(`${ctx}.endDate is before hireDate`);
    reqMoney(row, 'baseSalary', ctx);
    optInt(row, 'dependents', ctx, 0, 20, 0);
    optDate(row, 'archivedAt', ctx);
    optDate(row, 'createdAt', ctx);
  });

  data.attendance.forEach((row, i) => {
    const ctx = `attendance[${i}]`;
    assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
    reqDate(row, 'date', ctx);
    reqEnum(row, 'status', ctx, ['PRESENT', 'ABSENT', 'LEAVE', 'SICK'] as const, 'PRESENT');
    optString(row, 'note', ctx, 500);
    optDate(row, 'createdAt', ctx);
  });

  data.leaveRequests.forEach((row, i) => {
    const ctx = `leaveRequests[${i}]`;
    assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
    reqEnum(row, 'type', ctx, ['ANNUAL', 'SICK', 'UNPAID', 'OTHER'] as const, 'ANNUAL');
    const startDate = reqDate(row, 'startDate', ctx);
    const endDate = reqDate(row, 'endDate', ctx);
    if (endDate < startDate) fail(`${ctx}.endDate is before startDate`);
    reqEnum(row, 'status', ctx, ['PENDING', 'APPROVED', 'REJECTED'] as const, 'PENDING');
    optString(row, 'reason', ctx, 500);
    // decidedById is a user id and is never exported/imported.
    optDate(row, 'createdAt', ctx);
  });

  data.payrollRuns.forEach((row, i) => {
    const ctx = `payrollRuns[${i}]`;
    reqInt(row, 'periodYear', ctx, 2000, 2100);
    reqInt(row, 'periodMonth', ctx, 1, 12);
    reqEnum(row, 'status', ctx, ['DRAFT', 'FINALIZED'] as const, 'DRAFT');
    optMoney(row, 'totalGross', ctx);
    optMoney(row, 'totalNet', ctx);
    optMoney(row, 'totalWithheld', ctx);
    // createdById is a user id and is never exported/imported.
    optDate(row, 'finalizedAt', ctx);
    optDate(row, 'createdAt', ctx);
  });

  data.payslips.forEach((row, i) => {
    const ctx = `payslips[${i}]`;
    assertRef(payrollRunIds, reqString(row, 'payrollRunId', ctx, 128), ctx, 'payrollRun');
    assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
    reqString(row, 'employeeName', ctx, 160);
    reqString(row, 'position', ctx, 120);
    reqMoney(row, 'baseSalary', ctx);
    reqInt(row, 'workedDays', ctx, 0, 31);
    reqInt(row, 'absentDays', ctx, 0, 31);
    const gross = Number(reqMoney(row, 'gross', ctx));
    const withheld =
      Number(reqMoney(row, 'cnss', ctx)) +
      Number(reqMoney(row, 'amo', ctx)) +
      Number(reqMoney(row, 'ir', ctx));
    const net = Number(reqMoney(row, 'net', ctx));
    if (Math.abs(gross - withheld - net) > 0.01) {
      fail(`${ctx} gross does not equal net + cnss + amo + ir`);
    }
    if (!isRow(row.breakdown)) fail(`${ctx}.breakdown must be an object`);
    optDate(row, 'createdAt', ctx);
  });

  // Employee documents: METADATA ONLY. The file blob (`data`) and the
  // uploader's user id are never part of a backup; a row carrying a
  // blob is rejected outright rather than silently imported.
  data.employeeDocuments.forEach((row, i) => {
    const ctx = `employeeDocuments[${i}]`;
    if (row.data !== undefined) {
      fail(`${ctx}.data must not be included (document metadata only)`);
    }
    assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
    reqString(row, 'name', ctx, 255);
    reqString(row, 'mimeType', ctx, 128);
    reqInt(row, 'sizeBytes', ctx, 0, 100_000_000);
    optDate(row, 'createdAt', ctx);
  });

  data.notifications.forEach((row, i) => {
    const ctx = `notifications[${i}]`;
    reqString(row, 'type', ctx, 64);
    reqString(row, 'severity', ctx, 32);
    optString(row, 'entityType', ctx, 64);
    optString(row, 'entityId', ctx, 128);
    if (!isRow(row.params)) fail(`${ctx}.params must be an object`);
    optDate(row, 'readAt', ctx);
    optDate(row, 'resolvedAt', ctx);
    optDate(row, 'createdAt', ctx);
  });

  data.auditEvents.forEach((row, i) => {
    const ctx = `auditEvents[${i}]`;
    reqString(row, 'action', ctx, 64);
    reqString(row, 'entity', ctx, 64);
    optString(row, 'actorName', ctx, 120);
    optString(row, 'entityId', ctx, 128);
    if (
      row.metadata !== undefined &&
      row.metadata !== null &&
      !isRow(row.metadata)
    ) {
      fail(`${ctx}.metadata must be an object or null`);
    }
    optDate(row, 'createdAt', ctx);
  });

  return { organization, data, totalRows };
}

/**
 * Organization backup/restore (OWNER only, enforced by permission).
 * Export is a whitelist serialisation: no password hashes, refresh
 * tokens, memberships or user emails ever leave. AuthToken,
 * AuthRateLimit and AiRateLimit rows are operational state and are
 * never exported either; employee documents leave as metadata only
 * (never the file blob). Import creates a NEW
 * organization (the importer becomes its OWNER), remaps every id, and
 * preserves totals, stock levels and invoice numbers; invoice
 * counters are rebuilt from the highest imported number per year.
 */
@Injectable()
export class BackupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async export(auth: AuthContext, includeAudit = false) {
    const organizationId = auth.organizationId;
    const where = { organizationId };
    const orderBy = { createdAt: 'asc' as const };
    const [
      organization,
      categories,
      warehouses,
      products,
      stockLevels,
      movements,
      customers,
      orders,
      suppliers,
      purchaseOrders,
      invoices,
      deliveryNotes,
      customerReturns,
      lots,
      expenses,
      purchaseReceipts,
      promoCodes,
      employees,
      attendance,
      leaveRequests,
      payrollRuns,
      payslips,
      employeeDocuments,
      notifications,
      auditEvents,
    ] =
      await this.prisma.withOrganization(
        organizationId,
        (tx) =>
          Promise.all([
            tx.organization.findUnique({ where: { id: organizationId } }),
            tx.category.findMany({ where, orderBy }),
            tx.warehouse.findMany({ where, orderBy }),
            tx.product.findMany({ where, orderBy }),
            tx.stockLevel.findMany({ where, orderBy }),
            tx.stockMovement.findMany({ where, orderBy }),
            tx.customer.findMany({ where, orderBy }),
            tx.salesOrder.findMany({
              where,
              include: { items: true },
              orderBy,
            }),
            tx.supplier.findMany({ where, orderBy }),
            tx.purchaseOrder.findMany({
              where,
              include: { items: true },
              orderBy,
            }),
            tx.invoice.findMany({ where, orderBy }),
            // Round-3 collections; guarded so partial clients degrade.
            typeof tx.deliveryNote?.findMany === 'function'
              ? tx.deliveryNote.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.customerReturn?.findMany === 'function'
              ? tx.customerReturn.findMany({
                  where,
                  include: { items: true },
                  orderBy,
                })
              : Promise.resolve([]),
            typeof tx.lot?.findMany === 'function'
              ? tx.lot.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.expense?.findMany === 'function'
              ? tx.expense.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.purchaseReceipt?.findMany === 'function'
              ? tx.purchaseReceipt.findMany({ where, orderBy })
              : Promise.resolve([]),
            // v0.6 collections; guarded so partial clients degrade.
            typeof tx.promoCode?.findMany === 'function'
              ? tx.promoCode.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.employee?.findMany === 'function'
              ? tx.employee.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.attendance?.findMany === 'function'
              ? tx.attendance.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.leaveRequest?.findMany === 'function'
              ? tx.leaveRequest.findMany({ where, orderBy })
              : Promise.resolve([]),
            typeof tx.payrollRun?.findMany === 'function'
              ? tx.payrollRun.findMany({ where, orderBy })
              : Promise.resolve([]),
            // Payslip has no organizationId; scope through its payroll run.
            typeof tx.payslip?.findMany === 'function'
              ? tx.payslip.findMany({
                  where: { payrollRun: { organizationId } },
                  orderBy,
                })
              : Promise.resolve([]),
            // Metadata ONLY: the `data` blob (and uploadedById) is never
            // even selected, so it cannot leak into the JSON backup.
            typeof tx.employeeDocument?.findMany === 'function'
              ? tx.employeeDocument.findMany({
                  where,
                  orderBy,
                  select: {
                    id: true,
                    employeeId: true,
                    name: true,
                    mimeType: true,
                    sizeBytes: true,
                    createdAt: true,
                  },
                })
              : Promise.resolve([]),
            tx.notification.findMany({ where, orderBy }),
            includeAudit
              ? tx.auditEvent.findMany({ where, orderBy })
              : Promise.resolve([]),
          ]),
        { timeout: 55_000 },
      );
    if (!organization) fail('organization not found');

    const backup = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      organization: {
        name: organization.name,
        legalName: organization.legalName ?? null,
        ice: organization.ice ?? null,
        taxId: organization.taxId ?? null,
        rc: organization.rc ?? null,
        address: organization.address ?? null,
        phone: organization.phone ?? null,
      },
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        createdAt: c.createdAt,
      })),
      warehouses: warehouses.map((w) => ({
        id: w.id,
        name: w.name,
        code: w.code ?? null,
        isDefault: w.isDefault,
        archivedAt: w.archivedAt ?? null,
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
      })),
      products: products.map((p) => ({
        id: p.id,
        categoryId: p.categoryId ?? null,
        name: p.name,
        sku: p.sku,
        unitPrice: moneyString(p.unitPrice),
        costPrice: moneyString(p.costPrice ?? 0),
        taxRate: p.taxRate ?? 20,
        stock: p.stock,
        reorderLevel: p.reorderLevel,
        trackLots: p.trackLots ?? false,
        archivedAt: p.archivedAt ?? null,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      })),
      stockLevels: stockLevels.map((l) => ({
        id: l.id,
        productId: l.productId,
        warehouseId: l.warehouseId,
        quantity: l.quantity,
      })),
      movements: movements.map((m) => ({
        id: m.id,
        productId: m.productId,
        warehouseId: m.warehouseId ?? null,
        transferGroupId: m.transferGroupId ?? null,
        quantity: m.quantity,
        reason: m.reason,
        createdAt: m.createdAt,
      })),
      customers: customers.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email ?? null,
        phone: c.phone ?? null,
        address: c.address ?? null,
        notes: c.notes ?? null,
        discountPercent: moneyString(c.discountPercent ?? 0),
        archivedAt: c.archivedAt ?? null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      })),
      orders: orders.map((o) => ({
        id: o.id,
        customerId: o.customerId,
        customerName: o.customerName,
        warehouseId: o.warehouseId ?? null,
        status: o.status,
        total: moneyString(o.total),
        discountTotal: moneyString(o.discountTotal ?? 0),
        discountLabel: o.discountLabel ?? null,
        promoCodeId: o.promoCodeId ?? null,
        idempotencyKey: o.idempotencyKey,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        items: o.items.map((item) => ({
          id: item.id,
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          unitPrice: moneyString(item.unitPrice),
          costPrice: moneyString(item.costPrice ?? 0),
          quantity: item.quantity,
          lineTotal: moneyString(item.lineTotal),
          lotAllocations: item.lotAllocations ?? null,
        })),
      })),
      suppliers: suppliers.map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email ?? null,
        phone: s.phone ?? null,
        address: s.address ?? null,
        ice: s.ice ?? null,
        archivedAt: s.archivedAt ?? null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
      purchaseOrders: purchaseOrders.map((po) => ({
        id: po.id,
        supplierId: po.supplierId,
        supplierName: po.supplierName,
        status: po.status,
        total: moneyString(po.total),
        createdAt: po.createdAt,
        updatedAt: po.updatedAt,
        items: po.items.map((item) => ({
          id: item.id,
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          quantity: item.quantity,
          receivedQty: item.receivedQty,
          unitCost: moneyString(item.unitCost),
          lineTotal: moneyString(item.lineTotal),
        })),
      })),
      invoices: invoices.map((inv) => ({
        id: inv.id,
        orderId: inv.orderId,
        number: inv.number,
        issuedAt: inv.issuedAt,
        dueDate: inv.dueDate,
        paidAt: inv.paidAt ?? null,
        status: inv.status,
        subtotalHt: moneyString(inv.subtotalHt),
        discountHt: moneyString(inv.discountHt ?? 0),
        discountLabel: inv.discountLabel ?? null,
        totalTva: moneyString(inv.totalTva),
        totalTtc: moneyString(inv.totalTtc),
        customerSnapshot: inv.customerSnapshot,
        orgSnapshot: inv.orgSnapshot,
        lines: inv.lines,
        createdAt: inv.createdAt,
        updatedAt: inv.updatedAt,
      })),
      deliveryNotes: deliveryNotes.map((n) => ({
        id: n.id,
        orderId: n.orderId,
        number: n.number,
        status: n.status,
        warehouseId: n.warehouseId ?? null,
        warehouseName: n.warehouseName ?? null,
        customerName: n.customerName,
        recipientName: n.recipientName,
        deliveryAddress: n.deliveryAddress ?? null,
        deliveryDate: n.deliveryDate ?? null,
        deliveredAt: n.deliveredAt ?? null,
        receivedBy: n.receivedBy ?? null,
        items: n.items,
        customerSnapshot: n.customerSnapshot,
        orgSnapshot: n.orgSnapshot,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      })),
      customerReturns: customerReturns.map((r) => ({
        id: r.id,
        orderId: r.orderId,
        invoiceId: r.invoiceId ?? null,
        customerId: r.customerId,
        customerName: r.customerName,
        warehouseId: r.warehouseId ?? null,
        warehouseName: r.warehouseName ?? null,
        number: r.number,
        status: r.status,
        reason: r.reason ?? null,
        subtotalHt: moneyString(r.subtotalHt),
        totalTva: moneyString(r.totalTva),
        totalTtc: moneyString(r.totalTtc),
        customerSnapshot: r.customerSnapshot,
        orgSnapshot: r.orgSnapshot,
        confirmedAt: r.confirmedAt,
        cancelledAt: r.cancelledAt ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        items: r.items.map((item) => ({
          id: item.id,
          orderItemId: item.orderItemId ?? null,
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          condition: item.condition,
          quantity: item.quantity,
          unitPrice: moneyString(item.unitPrice),
          costPrice: moneyString(item.costPrice ?? 0),
          taxRate: item.taxRate ?? 20,
          lineHt: moneyString(item.lineHt),
          lineTva: moneyString(item.lineTva),
          lineTtc: moneyString(item.lineTtc),
          lotAllocations: item.lotAllocations ?? null,
        })),
      })),
      lots: lots.map((l) => ({
        id: l.id,
        productId: l.productId,
        warehouseId: l.warehouseId,
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate ?? null,
        quantity: l.quantity,
        receivedAt: l.receivedAt,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      })),
      expenses: expenses.map((e) => ({
        id: e.id,
        category: e.category,
        label: e.label,
        amount: moneyString(e.amount),
        date: e.date,
        paymentMethod: e.paymentMethod ?? 'CASH',
        supplierId: e.supplierId ?? null,
        note: e.note ?? null,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
      })),
      purchaseReceipts: purchaseReceipts.map((r) => ({
        id: r.id,
        purchaseOrderId: r.purchaseOrderId,
        productId: r.productId,
        warehouseId: r.warehouseId ?? null,
        quantity: r.quantity,
        unitCost: moneyString(r.unitCost),
        total: moneyString(r.total),
        createdAt: r.createdAt,
      })),
      promoCodes: promoCodes.map((c) => ({
        id: c.id,
        code: c.code,
        type: c.type,
        value: moneyString(c.value),
        minSubtotalHt:
          c.minSubtotalHt === null || c.minSubtotalHt === undefined
            ? null
            : moneyString(c.minSubtotalHt),
        maxUses: c.maxUses ?? null,
        usedCount: c.usedCount ?? 0,
        validFrom: c.validFrom ?? null,
        validUntil: c.validUntil ?? null,
        active: c.active ?? true,
        customerId: c.customerId ?? null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      })),
      employees: employees.map((e) => ({
        id: e.id,
        firstName: e.firstName,
        lastName: e.lastName,
        email: e.email ?? null,
        phone: e.phone ?? null,
        cin: e.cin ?? null,
        position: e.position,
        department: e.department ?? null,
        contractType: e.contractType ?? 'CDI',
        hireDate: e.hireDate,
        endDate: e.endDate ?? null,
        baseSalary: moneyString(e.baseSalary),
        dependents: e.dependents ?? 0,
        archivedAt: e.archivedAt ?? null,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
      })),
      attendance: attendance.map((a) => ({
        id: a.id,
        employeeId: a.employeeId,
        date: a.date,
        status: a.status ?? 'PRESENT',
        note: a.note ?? null,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      })),
      leaveRequests: leaveRequests.map((l) => ({
        id: l.id,
        employeeId: l.employeeId,
        type: l.type ?? 'ANNUAL',
        startDate: l.startDate,
        endDate: l.endDate,
        status: l.status ?? 'PENDING',
        reason: l.reason ?? null,
        // decidedById (user id) is not exported.
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      })),
      payrollRuns: payrollRuns.map((r) => ({
        id: r.id,
        periodYear: r.periodYear,
        periodMonth: r.periodMonth,
        status: r.status ?? 'DRAFT',
        totalGross: moneyString(r.totalGross ?? 0),
        totalNet: moneyString(r.totalNet ?? 0),
        totalWithheld: moneyString(r.totalWithheld ?? 0),
        // createdById (user id) is not exported.
        finalizedAt: r.finalizedAt ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
      payslips: payslips.map((slip) => ({
        id: slip.id,
        payrollRunId: slip.payrollRunId,
        employeeId: slip.employeeId,
        employeeName: slip.employeeName,
        position: slip.position,
        baseSalary: moneyString(slip.baseSalary),
        workedDays: slip.workedDays,
        absentDays: slip.absentDays,
        gross: moneyString(slip.gross),
        cnss: moneyString(slip.cnss),
        amo: moneyString(slip.amo),
        ir: moneyString(slip.ir),
        net: moneyString(slip.net),
        breakdown: slip.breakdown,
        createdAt: slip.createdAt,
      })),
      // Metadata only (see the select above): no `data` blob, no
      // uploadedById. Import does not recreate document rows.
      employeeDocuments: employeeDocuments.map((d) => ({
        id: d.id,
        employeeId: d.employeeId,
        name: d.name,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        createdAt: d.createdAt,
      })),
      notifications: notifications.map((n) => ({
        id: n.id,
        type: n.type,
        severity: n.severity,
        entityType: n.entityType ?? null,
        entityId: n.entityId ?? null,
        dedupeKey: n.dedupeKey,
        params: n.params,
        readAt: n.readAt ?? null,
        resolvedAt: n.resolvedAt ?? null,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      })),
      ...(includeAudit
        ? {
            auditEvents: auditEvents.map((e) => ({
              id: e.id,
              actorName: e.actorName ?? null,
              action: e.action,
              entity: e.entity,
              entityId: e.entityId ?? null,
              metadata: e.metadata ?? null,
              createdAt: e.createdAt,
            })),
          }
        : {}),
    };
    // After the scoped reads committed: recordFor self-scopes.
    await this.audit.recordFor(auth, organizationId, 'backup.export', 'organization', organizationId, {
      includeAudit,
    });
    return backup;
  }

  async import(auth: AuthContext, backup: unknown) {
    const { organization, data } = validateBackup(backup);

    // Slug clash: the imported copy is named "<name> (imported)".
    // The slug lookups below are deliberately unscoped: Organization
    // slugs are globally unique, so checking only the caller's org
    // would miss clashes (the unique constraint remains the backstop).
    let name = organization.name;
    let slug = slugify(name);
    if (await this.prisma.organization.findUnique({ where: { slug } })) {
      name = `${name} (imported)`.slice(0, 120);
      slug = slugify(name);
      if (await this.prisma.organization.findUnique({ where: { slug } })) {
        slug = `${slug}-${randomBytes(3).toString('hex')}`;
      }
    }

    const remap = new Map<string, string>();
    const newId = (oldId: string) => {
      const existing = remap.get(oldId);
      if (existing) return existing;
      const id = randomUUID();
      remap.set(oldId, id);
      return id;
    };
    const ref = (oldId: unknown) =>
      typeof oldId === 'string' && oldId ? newId(oldId) : null;
    const date = (value: unknown) =>
      value ? new Date(value as string) : undefined;
    const dateOrNull = (value: unknown) =>
      value ? new Date(value as string) : null;

    // Pre-generate the new organization's id so the whole import
    // transaction can run scoped to it: Organization/Membership and
    // every tenant insert then pass the RLS WITH CHECK for the NEW
    // org (scoping to the caller's org would reject them all).
    // Validation above already ran, so an invalid payload never
    // opens this transaction.
    const newOrganizationId = randomUUID();
    const result = await this.prisma.withOrganization(
      newOrganizationId,
      async (tx) => {
        const org = await tx.organization.create({
          data: { id: newOrganizationId, ...organization, name, slug },
        });
        const organizationId = org.id;
        await tx.membership.create({
          data: { userId: auth.userId, organizationId, role: 'OWNER' },
        });

        // Warehouses: exactly one default (first flagged, else first,
        // else a fresh Main warehouse).
        const warehouseRows = data.warehouses.map((w) => ({
          id: newId(w.id as string),
          organizationId,
          name: w.name as string,
          code: (w.code as string | null) ?? null,
          isDefault: false,
          archivedAt: dateOrNull(w.archivedAt),
          createdAt: date(w.createdAt),
          updatedAt: date(w.updatedAt),
        }));
        let defaultWarehouseId: string;
        if (warehouseRows.length === 0) {
          const created = await tx.warehouse.create({
            data: { organizationId, name: 'Main warehouse', isDefault: true },
          });
          defaultWarehouseId = created.id;
        } else {
          const flagged = data.warehouses.findIndex(
            (w) => w.isDefault === true && !w.archivedAt,
          );
          const defaultIndex = flagged >= 0 ? flagged : 0;
          warehouseRows[defaultIndex].isDefault = true;
          warehouseRows[defaultIndex].archivedAt = null;
          defaultWarehouseId = warehouseRows[defaultIndex].id;
          await tx.warehouse.createMany({ data: warehouseRows });
        }

        if (data.categories.length > 0) {
          await tx.category.createMany({
            data: data.categories.map((c) => ({
              id: newId(c.id as string),
              organizationId,
              name: c.name as string,
              createdAt: date(c.createdAt),
            })),
          });
        }
        if (data.products.length > 0) {
          await tx.product.createMany({
            data: data.products.map((p) => ({
              id: newId(p.id as string),
              organizationId,
              categoryId: ref(p.categoryId),
              name: p.name as string,
              sku: p.sku as string,
              unitPrice: reqMoney(p, 'unitPrice', 'products'),
              costPrice:
                p.costPrice !== undefined ? reqMoney(p, 'costPrice', 'products') : '0.00',
              taxRate: (p.taxRate as number | undefined) ?? 20,
              stock: p.stock as number,
              reorderLevel: (p.reorderLevel as number | undefined) ?? 5,
              trackLots: p.trackLots === true,
              archivedAt: dateOrNull(p.archivedAt),
              createdAt: date(p.createdAt),
              updatedAt: date(p.updatedAt),
            })),
          });
        }

        // Levels from the backup, plus a default-warehouse level for any
        // product that had none (quantity = its cached stock).
        const productsWithLevels = new Set(
          data.stockLevels.map((l) => l.productId as string),
        );
        const levelRows = data.stockLevels.map((l) => ({
          id: newId(l.id as string),
          organizationId,
          productId: newId(l.productId as string),
          warehouseId: newId(l.warehouseId as string),
          quantity: l.quantity as number,
        }));
        for (const product of data.products) {
          if (!productsWithLevels.has(product.id as string)) {
            levelRows.push({
              id: randomUUID(),
              organizationId,
              productId: newId(product.id as string),
              warehouseId: defaultWarehouseId,
              quantity: product.stock as number,
            });
          }
        }
        if (levelRows.length > 0) {
          await tx.stockLevel.createMany({ data: levelRows });
        }

        // Lots (remapped), plus LEGACY lots for trackLots products the
        // backup carried without lots, so the lot invariant holds.
        const lotRows = data.lots.map((l) => ({
          id: newId(l.id as string),
          organizationId,
          productId: newId(l.productId as string),
          warehouseId: newId(l.warehouseId as string),
          lotNumber: l.lotNumber as string,
          expiryDate: dateOrNull(l.expiryDate),
          quantity: l.quantity as number,
          receivedAt: date(l.receivedAt),
          createdAt: date(l.createdAt),
          updatedAt: date(l.updatedAt),
        }));
        const productsWithImportedLots = new Set(
          data.lots.map((l) => l.productId as string),
        );
        for (const product of data.products) {
          if (product.trackLots !== true) continue;
          if (productsWithImportedLots.has(product.id as string)) continue;
          for (const level of levelRows) {
            if (level.productId !== newId(product.id as string)) continue;
            if (level.quantity <= 0) continue;
            lotRows.push({
              id: randomUUID(),
              organizationId,
              productId: level.productId,
              warehouseId: level.warehouseId,
              lotNumber: 'LEGACY',
              expiryDate: null,
              quantity: level.quantity,
              receivedAt: undefined,
              createdAt: undefined,
              updatedAt: undefined,
            });
          }
        }
        if (lotRows.length > 0) {
          await tx.lot.createMany({ data: lotRows });
        }

        if (data.movements.length > 0) {
          await tx.stockMovement.createMany({
            data: data.movements.map((m) => ({
              id: newId(m.id as string),
              organizationId,
              productId: newId(m.productId as string),
              warehouseId: ref(m.warehouseId),
              transferGroupId: (m.transferGroupId as string | null) ?? null,
              quantity: m.quantity as number,
              reason: m.reason as string,
              createdAt: date(m.createdAt),
            })),
          });
        }
        if (data.customers.length > 0) {
          await tx.customer.createMany({
            data: data.customers.map((c) => ({
              id: newId(c.id as string),
              organizationId,
              name: c.name as string,
              email: (c.email as string | null) ?? null,
              phone: (c.phone as string | null) ?? null,
              address: (c.address as string | null) ?? null,
              notes: (c.notes as string | null) ?? null,
              discountPercent: optPercent(c, 'discountPercent', 'customers'),
              archivedAt: dateOrNull(c.archivedAt),
              createdAt: date(c.createdAt),
              updatedAt: date(c.updatedAt),
            })),
          });
        }
        if (data.suppliers.length > 0) {
          await tx.supplier.createMany({
            data: data.suppliers.map((s) => ({
              id: newId(s.id as string),
              organizationId,
              name: s.name as string,
              email: (s.email as string | null) ?? null,
              phone: (s.phone as string | null) ?? null,
              address: (s.address as string | null) ?? null,
              ice: (s.ice as string | null) ?? null,
              archivedAt: dateOrNull(s.archivedAt),
              createdAt: date(s.createdAt),
              updatedAt: date(s.updatedAt),
            })),
          });
        }
        if (data.promoCodes.length > 0) {
          await tx.promoCode.createMany({
            data: data.promoCodes.map((c) => ({
              id: newId(c.id as string),
              organizationId,
              code: c.code as string,
              type: ((c.type as string | undefined) ?? 'PERCENT') as 'PERCENT' | 'FIXED',
              value: reqMoney(c, 'value', 'promoCodes'),
              minSubtotalHt: optMoneyOrNull(c, 'minSubtotalHt', 'promoCodes'),
              maxUses: optIntOrNull(c, 'maxUses', 'promoCodes', 1, 1_000_000),
              usedCount: (c.usedCount as number | undefined) ?? 0,
              validFrom: dateOrNull(c.validFrom),
              validUntil: dateOrNull(c.validUntil),
              active: c.active !== false,
              customerId: ref(c.customerId),
              createdAt: date(c.createdAt),
              updatedAt: date(c.updatedAt),
            })),
          });
        }
        if (data.orders.length > 0) {
          await tx.salesOrder.createMany({
            data: data.orders.map((o) => ({
              id: newId(o.id as string),
              organizationId,
              customerId: newId(o.customerId as string),
              customerName: o.customerName as string,
              warehouseId: ref(o.warehouseId),
              status: ((o.status as string | undefined) ?? 'CONFIRMED') as 'CONFIRMED' | 'CANCELLED',
              total: reqMoney(o, 'total', 'orders'),
              discountTotal: optMoney(o, 'discountTotal', 'orders'),
              discountLabel: (o.discountLabel as string | null) ?? null,
              promoCodeId: ref(o.promoCodeId),
              idempotencyKey: o.idempotencyKey as string,
              createdAt: date(o.createdAt),
              updatedAt: date(o.updatedAt),
            })),
          });
          const itemRows = data.orders.flatMap((o) =>
            (o.items as Row[]).map((item) => ({
              id: typeof item.id === 'string' ? newId(item.id) : randomUUID(),
              orderId: newId(o.id as string),
              productId: newId(item.productId as string),
              productName: item.productName as string,
              sku: item.sku as string,
              unitPrice: reqMoney(item, 'unitPrice', 'orders.items'),
              costPrice:
                item.costPrice !== undefined
                  ? reqMoney(item, 'costPrice', 'orders.items')
                  : '0.00',
              quantity: item.quantity as number,
              lineTotal: reqMoney(item, 'lineTotal', 'orders.items'),
              lotAllocations: Array.isArray(item.lotAllocations)
                ? ((item.lotAllocations as Row[]).map((allocation) => ({
                    ...allocation,
                    lotId:
                      typeof allocation.lotId === 'string' &&
                      remap.has(allocation.lotId)
                        ? remap.get(allocation.lotId)
                        : null,
                  })) as never)
                : Prisma.DbNull,
            })),
          );
          if (itemRows.length > 0) {
            await tx.salesOrderItem.createMany({ data: itemRows });
          }
        }
        if (data.purchaseOrders.length > 0) {
          await tx.purchaseOrder.createMany({
            data: data.purchaseOrders.map((po) => ({
              id: newId(po.id as string),
              organizationId,
              supplierId: newId(po.supplierId as string),
              supplierName: po.supplierName as string,
              status: ((po.status as string | undefined) ?? 'DRAFT') as
                | 'DRAFT'
                | 'PENDING_APPROVAL'
                | 'APPROVED'
                | 'PARTIALLY_RECEIVED'
                | 'RECEIVED'
                | 'CANCELLED',
              total: reqMoney(po, 'total', 'purchaseOrders'),
              // Original user ids are not exported; the importer owns
              // the imported history.
              createdById: auth.userId,
              approvedById:
                po.status &&
                !['DRAFT', 'PENDING_APPROVAL', 'CANCELLED'].includes(
                  po.status as string,
                )
                  ? auth.userId
                  : null,
              createdAt: date(po.createdAt),
              updatedAt: date(po.updatedAt),
            })),
          });
          const itemRows = data.purchaseOrders.flatMap((po) =>
            (po.items as Row[]).map((item) => ({
              id: typeof item.id === 'string' ? newId(item.id) : randomUUID(),
              purchaseOrderId: newId(po.id as string),
              productId: newId(item.productId as string),
              productName: item.productName as string,
              sku: item.sku as string,
              quantity: item.quantity as number,
              receivedQty: (item.receivedQty as number | undefined) ?? 0,
              unitCost: reqMoney(item, 'unitCost', 'purchaseOrders.items'),
              lineTotal: reqMoney(item, 'lineTotal', 'purchaseOrders.items'),
            })),
          );
          if (itemRows.length > 0) {
            await tx.purchaseOrderItem.createMany({ data: itemRows });
          }
        }
        if (data.invoices.length > 0) {
          await tx.invoice.createMany({
            data: data.invoices.map((inv) => ({
              id: newId(inv.id as string),
              organizationId,
              orderId: newId(inv.orderId as string),
              number: inv.number as string,
              issuedAt: new Date(inv.issuedAt as string),
              dueDate: new Date(inv.dueDate as string),
              paidAt: dateOrNull(inv.paidAt),
              status: ((inv.status as string | undefined) ?? 'ISSUED') as 'ISSUED' | 'PAID' | 'CANCELLED',
              subtotalHt: reqMoney(inv, 'subtotalHt', 'invoices'),
              discountHt: optMoney(inv, 'discountHt', 'invoices'),
              discountLabel: (inv.discountLabel as string | null) ?? null,
              totalTva: reqMoney(inv, 'totalTva', 'invoices'),
              totalTtc: reqMoney(inv, 'totalTtc', 'invoices'),
              customerSnapshot: inv.customerSnapshot as never,
              orgSnapshot: inv.orgSnapshot as never,
              lines: inv.lines as never,
              createdAt: date(inv.createdAt),
              updatedAt: date(inv.updatedAt),
            })),
          });
          // Rebuild counters from the highest FAC-YYYY-NNNN per year so
          // new invoices never reuse an imported number.
          const counters = new Map<number, number>();
          for (const inv of data.invoices) {
            const match = /^FAC-(\d{4})-(\d+)$/.exec(inv.number as string);
            if (!match) continue;
            const year = Number(match[1]);
            const seq = Number(match[2]);
            counters.set(year, Math.max(counters.get(year) ?? 0, seq));
          }
          for (const [year, lastNumber] of counters) {
            await tx.invoiceCounter.create({
              data: { organizationId, year, lastNumber },
            });
          }
        }
        if (data.deliveryNotes.length > 0) {
          await tx.deliveryNote.createMany({
            data: data.deliveryNotes.map((n) => ({
              id: newId(n.id as string),
              organizationId,
              orderId: newId(n.orderId as string),
              number: n.number as string,
              status: ((n.status as string | undefined) ?? 'PREPARED') as
                | 'PREPARED'
                | 'DELIVERED'
                | 'CANCELLED',
              warehouseId: ref(n.warehouseId),
              warehouseName: (n.warehouseName as string | null) ?? null,
              customerName: n.customerName as string,
              recipientName: n.recipientName as string,
              deliveryAddress: (n.deliveryAddress as string | null) ?? null,
              deliveryDate: dateOrNull(n.deliveryDate),
              deliveredAt: dateOrNull(n.deliveredAt),
              receivedBy: (n.receivedBy as string | null) ?? null,
              items: (n.items as Row[]).map((item) => ({
                ...item,
                productId: newId(item.productId as string),
              })) as never,
              customerSnapshot: n.customerSnapshot as never,
              orgSnapshot: n.orgSnapshot as never,
              createdById: auth.userId,
              createdAt: date(n.createdAt),
              updatedAt: date(n.updatedAt),
            })),
          });
          // Rebuild counters from the highest BL-YYYY-NNNN per year.
          const counters = new Map<number, number>();
          for (const note of data.deliveryNotes) {
            const match = /^BL-(\d{4})-(\d+)$/.exec(note.number as string);
            if (!match) continue;
            const year = Number(match[1]);
            const seq = Number(match[2]);
            counters.set(year, Math.max(counters.get(year) ?? 0, seq));
          }
          for (const [year, lastNumber] of counters) {
            await tx.deliveryNoteCounter.create({
              data: { organizationId, year, lastNumber },
            });
          }
        }
        if (data.customerReturns.length > 0) {
          await tx.customerReturn.createMany({
            data: data.customerReturns.map((r) => ({
              id: newId(r.id as string),
              organizationId,
              orderId: newId(r.orderId as string),
              invoiceId:
                typeof r.invoiceId === 'string' && remap.has(r.invoiceId)
                  ? remap.get(r.invoiceId)
                  : null,
              customerId: newId(r.customerId as string),
              customerName: r.customerName as string,
              warehouseId: ref(r.warehouseId),
              warehouseName: (r.warehouseName as string | null) ?? null,
              number: r.number as string,
              status: ((r.status as string | undefined) ?? 'CONFIRMED') as
                | 'CONFIRMED'
                | 'CANCELLED',
              reason: (r.reason as string | null) ?? null,
              subtotalHt: reqMoney(r, 'subtotalHt', 'customerReturns'),
              totalTva: reqMoney(r, 'totalTva', 'customerReturns'),
              totalTtc: reqMoney(r, 'totalTtc', 'customerReturns'),
              customerSnapshot: r.customerSnapshot as never,
              orgSnapshot: r.orgSnapshot as never,
              createdById: auth.userId,
              confirmedAt: date(r.confirmedAt),
              cancelledAt: dateOrNull(r.cancelledAt),
              createdAt: date(r.createdAt),
              updatedAt: date(r.updatedAt),
            })),
          });
          const returnItemRows = data.customerReturns.flatMap((r) =>
            (r.items as Row[]).map((item) => ({
              id: typeof item.id === 'string' ? newId(item.id) : randomUUID(),
              returnId: newId(r.id as string),
              orderItemId:
                typeof item.orderItemId === 'string' &&
                remap.has(item.orderItemId)
                  ? remap.get(item.orderItemId)
                  : null,
              productId: newId(item.productId as string),
              productName: item.productName as string,
              sku: item.sku as string,
              condition: ((item.condition as string | undefined) ??
                'RESELLABLE') as 'RESELLABLE' | 'DAMAGED',
              quantity: item.quantity as number,
              unitPrice: reqMoney(item, 'unitPrice', 'customerReturns.items'),
              costPrice:
                item.costPrice !== undefined
                  ? reqMoney(item, 'costPrice', 'customerReturns.items')
                  : '0.00',
              taxRate: (item.taxRate as number | undefined) ?? 20,
              lineHt: reqMoney(item, 'lineHt', 'customerReturns.items'),
              lineTva: reqMoney(item, 'lineTva', 'customerReturns.items'),
              lineTtc: reqMoney(item, 'lineTtc', 'customerReturns.items'),
              lotAllocations: Array.isArray(item.lotAllocations)
                ? ((item.lotAllocations as Row[]).map((allocation) => ({
                    ...allocation,
                    lotId:
                      typeof allocation.lotId === 'string' &&
                      remap.has(allocation.lotId)
                        ? remap.get(allocation.lotId)
                        : null,
                  })) as never)
                : Prisma.DbNull,
            })),
          );
          if (returnItemRows.length > 0) {
            await tx.customerReturnItem.createMany({ data: returnItemRows });
          }
          // Rebuild counters from the highest RET-YYYY-NNNN per year.
          const counters = new Map<number, number>();
          for (const ret of data.customerReturns) {
            const match = /^RET-(\d{4})-(\d+)$/.exec(ret.number as string);
            if (!match) continue;
            const year = Number(match[1]);
            const seq = Number(match[2]);
            counters.set(year, Math.max(counters.get(year) ?? 0, seq));
          }
          for (const [year, lastNumber] of counters) {
            await tx.customerReturnCounter.create({
              data: { organizationId, year, lastNumber },
            });
          }
        }
        if (data.expenses.length > 0) {
          await tx.expense.createMany({
            data: data.expenses.map((e) => ({
              id: newId(e.id as string),
              organizationId,
              category: e.category as never,
              label: e.label as string,
              amount: reqMoney(e, 'amount', 'expenses'),
              date: new Date(e.date as string),
              paymentMethod: ((e.paymentMethod as string | undefined) ??
                'CASH') as never,
              supplierId: ref(e.supplierId),
              note: (e.note as string | null) ?? null,
              createdById: auth.userId,
              createdAt: date(e.createdAt),
              updatedAt: date(e.updatedAt),
            })),
          });
        }
        if (data.purchaseReceipts.length > 0) {
          await tx.purchaseReceipt.createMany({
            data: data.purchaseReceipts.map((r) => ({
              id: newId(r.id as string),
              organizationId,
              purchaseOrderId: newId(r.purchaseOrderId as string),
              productId: newId(r.productId as string),
              warehouseId: ref(r.warehouseId),
              quantity: r.quantity as number,
              unitCost: reqMoney(r, 'unitCost', 'purchaseReceipts'),
              total: reqMoney(r, 'total', 'purchaseReceipts'),
              createdAt: date(r.createdAt),
            })),
          });
        }
        if (data.employees.length > 0) {
          await tx.employee.createMany({
            data: data.employees.map((e) => ({
              id: newId(e.id as string),
              organizationId,
              firstName: e.firstName as string,
              lastName: e.lastName as string,
              email: (e.email as string | null) ?? null,
              phone: (e.phone as string | null) ?? null,
              cin: (e.cin as string | null) ?? null,
              position: e.position as string,
              department: (e.department as string | null) ?? null,
              contractType: ((e.contractType as string | undefined) ?? 'CDI') as
                | 'CDI'
                | 'CDD'
                | 'STAGE'
                | 'FREELANCE',
              hireDate: new Date(e.hireDate as string),
              endDate: dateOrNull(e.endDate),
              baseSalary: reqMoney(e, 'baseSalary', 'employees'),
              dependents: (e.dependents as number | undefined) ?? 0,
              archivedAt: dateOrNull(e.archivedAt),
              createdAt: date(e.createdAt),
              updatedAt: date(e.updatedAt),
            })),
          });
        }
        if (data.attendance.length > 0) {
          await tx.attendance.createMany({
            data: data.attendance.map((a) => ({
              id: newId(a.id as string),
              organizationId,
              employeeId: newId(a.employeeId as string),
              date: new Date(a.date as string),
              status: ((a.status as string | undefined) ?? 'PRESENT') as
                | 'PRESENT'
                | 'ABSENT'
                | 'LEAVE'
                | 'SICK',
              note: (a.note as string | null) ?? null,
              createdAt: date(a.createdAt),
              updatedAt: date(a.updatedAt),
            })),
          });
        }
        if (data.leaveRequests.length > 0) {
          await tx.leaveRequest.createMany({
            data: data.leaveRequests.map((l) => ({
              id: newId(l.id as string),
              organizationId,
              employeeId: newId(l.employeeId as string),
              type: ((l.type as string | undefined) ?? 'ANNUAL') as
                | 'ANNUAL'
                | 'SICK'
                | 'UNPAID'
                | 'OTHER',
              startDate: new Date(l.startDate as string),
              endDate: new Date(l.endDate as string),
              status: ((l.status as string | undefined) ?? 'PENDING') as
                | 'PENDING'
                | 'APPROVED'
                | 'REJECTED',
              reason: (l.reason as string | null) ?? null,
              // Original decider ids are not exported; a decided request
              // is attributed to the importer (like purchase orders).
              decidedById:
                l.status && l.status !== 'PENDING' ? auth.userId : null,
              createdAt: date(l.createdAt),
              updatedAt: date(l.updatedAt),
            })),
          });
        }
        if (data.payrollRuns.length > 0) {
          await tx.payrollRun.createMany({
            data: data.payrollRuns.map((r) => ({
              id: newId(r.id as string),
              organizationId,
              periodYear: r.periodYear as number,
              periodMonth: r.periodMonth as number,
              status: ((r.status as string | undefined) ?? 'DRAFT') as
                | 'DRAFT'
                | 'FINALIZED',
              totalGross: optMoney(r, 'totalGross', 'payrollRuns'),
              totalNet: optMoney(r, 'totalNet', 'payrollRuns'),
              totalWithheld: optMoney(r, 'totalWithheld', 'payrollRuns'),
              // Original creator ids are not exported; the importer owns
              // the imported history.
              createdById: auth.userId,
              finalizedAt: dateOrNull(r.finalizedAt),
              createdAt: date(r.createdAt),
              updatedAt: date(r.updatedAt),
            })),
          });
        }
        if (data.payslips.length > 0) {
          await tx.payslip.createMany({
            data: data.payslips.map((slip) => ({
              id: newId(slip.id as string),
              payrollRunId: newId(slip.payrollRunId as string),
              employeeId: newId(slip.employeeId as string),
              employeeName: slip.employeeName as string,
              position: slip.position as string,
              baseSalary: reqMoney(slip, 'baseSalary', 'payslips'),
              workedDays: slip.workedDays as number,
              absentDays: slip.absentDays as number,
              gross: reqMoney(slip, 'gross', 'payslips'),
              cnss: reqMoney(slip, 'cnss', 'payslips'),
              amo: reqMoney(slip, 'amo', 'payslips'),
              ir: reqMoney(slip, 'ir', 'payslips'),
              net: reqMoney(slip, 'net', 'payslips'),
              breakdown: slip.breakdown as never,
              createdAt: date(slip.createdAt),
            })),
          });
        }
        // Employee documents are exported as metadata only (no blob),
        // so import intentionally recreates NO document rows: a row
        // without its file would be a broken download. The skipped
        // metadata count is reported in the import result counts
        // (employeeDocumentsSkipped) so the loss is visible, and the
        // files must be re-uploaded in the new organization.
        if (data.notifications.length > 0) {
          await tx.notification.createMany({
            data: data.notifications.map((n) => ({
              id: newId(n.id as string),
              organizationId,
              type: n.type as string,
              severity: n.severity as string,
              entityType: (n.entityType as string | null) ?? null,
              entityId:
                typeof n.entityId === 'string' && remap.has(n.entityId)
                  ? remap.get(n.entityId)
                  : null,
              // Alert dedupe keys/params embed entity ids; remap them so
              // evaluation reconciles instead of duplicating alerts.
              dedupeKey: (() => {
                const key = n.dedupeKey as string;
                const sep = key.lastIndexOf(':');
                const suffix = sep >= 0 ? key.slice(sep + 1) : '';
                return remap.has(suffix)
                  ? `${key.slice(0, sep + 1)}${remap.get(suffix)}`
                  : key;
              })(),
              params: (() => {
                const params = { ...(n.params as Row) };
                for (const field of [
                  'productId',
                  'invoiceId',
                  'lotId',
                  'customerId',
                  'employeeId',
                  'payrollRunId',
                  'promoCodeId',
                ]) {
                  const value = params[field];
                  if (typeof value === 'string' && remap.has(value)) {
                    params[field] = remap.get(value);
                  }
                }
                return params;
              })() as never,
              readAt: dateOrNull(n.readAt),
              resolvedAt: dateOrNull(n.resolvedAt),
              createdAt: date(n.createdAt),
              updatedAt: date(n.updatedAt),
            })),
          });
        }
        if (data.auditEvents.length > 0) {
          await tx.auditEvent.createMany({
            data: data.auditEvents.map((e) => ({
              id: newId(e.id as string),
              organizationId,
              actorId: null,
              actorName: (e.actorName as string | null) ?? null,
              action: e.action as string,
              entity: e.entity as string,
              entityId:
                typeof e.entityId === 'string' && remap.has(e.entityId)
                  ? remap.get(e.entityId)
                  : null,
              metadata: (e.metadata as never) ?? null,
              createdAt: date(e.createdAt),
            })),
          });
        }

        return { organizationId };
      },
      { timeout: 55_000 },
    );

    const counts = {
      categories: data.categories.length,
      warehouses: data.warehouses.length,
      products: data.products.length,
      stockLevels: data.stockLevels.length,
      movements: data.movements.length,
      customers: data.customers.length,
      orders: data.orders.length,
      suppliers: data.suppliers.length,
      purchaseOrders: data.purchaseOrders.length,
      invoices: data.invoices.length,
      deliveryNotes: data.deliveryNotes.length,
      customerReturns: data.customerReturns.length,
      lots: data.lots.length,
      expenses: data.expenses.length,
      purchaseReceipts: data.purchaseReceipts.length,
      promoCodes: data.promoCodes.length,
      employees: data.employees.length,
      attendance: data.attendance.length,
      leaveRequests: data.leaveRequests.length,
      payrollRuns: data.payrollRuns.length,
      payslips: data.payslips.length,
      // Metadata-only in the backup: never recreated (see above).
      employeeDocuments: 0,
      employeeDocumentsSkipped: data.employeeDocuments.length,
      notifications: data.notifications.length,
      auditEvents: data.auditEvents.length,
    };
    // Audit AFTER commit, without the import tx: each recordFor
    // self-scopes to its own org (new org, then caller's org) —
    // passing the new-org tx for the caller-org row would violate
    // the RLS GUC.
    await this.audit.recordFor(
      auth,
      result.organizationId,
      'backup.import',
      'organization',
      result.organizationId,
      { counts },
    );
    await this.audit.recordFor(auth, auth.organizationId, 'backup.import', 'organization', result.organizationId, {
      counts,
    });
    return { organizationId: result.organizationId, counts };
  }
}
