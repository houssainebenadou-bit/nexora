/** Backup validation phase: products, stock levels, movements, customers, suppliers, warehouses (split from backup.service.ts). */
import { TAX_RATES } from '../products/products.dto';
import { BackupValidationContext, assertRef, fail, optDate, optInt, optPercent, optString, reqInt, reqMoney, reqString } from './validation-helpers';

export function validateCatalog(ctx: BackupValidationContext): void {
  const { data, categoryIds, warehouseIds, productIds, customerIds, orderIds, supplierIds, purchaseOrderIds, invoiceIds, promoCodeIds, employeeIds, payrollRunIds } = ctx;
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
}
