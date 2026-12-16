/** Backup import phase: customers, suppliers, promo codes, orders, purchase orders (split from backup.service.ts).
 * Runs inside the import transaction, in phase order. */
import { BackupImportContext } from './import-context';
import { Row, optIntOrNull, optMoney, optMoneyOrNull, optPercent, reqMoney } from './validation-helpers';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

export async function importSales(ctx: BackupImportContext): Promise<void> {
  const { tx, auth, data, organizationId, remap, newId, ref, date, dateOrNull, defaultWarehouseId } = ctx;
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
}
