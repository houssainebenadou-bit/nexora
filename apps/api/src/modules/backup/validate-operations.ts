/** Backup validation phase: lots, expenses, purchase receipts, promo codes (split from backup.service.ts). */
import { BackupValidationContext, assertRef, fail, optBool, optDate, optInt, optIntOrNull, optMoneyOrNull, optString, reqDate, reqEnum, reqInt, reqMoney, reqString } from './validation-helpers';

export function validateOperations(ctx: BackupValidationContext): void {
  const { data, categoryIds, warehouseIds, productIds, customerIds, orderIds, supplierIds, purchaseOrderIds, invoiceIds, promoCodeIds, employeeIds, payrollRunIds } = ctx;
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
}
