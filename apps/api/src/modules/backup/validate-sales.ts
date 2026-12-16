/** Backup validation phase: orders, purchase orders, invoices, delivery notes, returns (split from backup.service.ts). */
import { TAX_RATES } from '../products/products.dto';
import { BackupValidationContext, Row, assertRef, fail, isRow, optDate, optInt, optMoney, optString, reqDate, reqEnum, reqInt, reqMoney, reqString } from './validation-helpers';

export function validateSales(ctx: BackupValidationContext): void {
  const { data, categoryIds, warehouseIds, productIds, customerIds, orderIds, supplierIds, purchaseOrderIds, invoiceIds, promoCodeIds, employeeIds, payrollRunIds } = ctx;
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
}
