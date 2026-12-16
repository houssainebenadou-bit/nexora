/** Backup import phase: invoices, delivery notes, returns, expenses, purchase receipts (split from backup.service.ts).
 * Runs inside the import transaction, in phase order. */
import { BackupImportContext } from './import-context';
import { Row, optMoney, reqMoney } from './validation-helpers';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

export async function importFinance(ctx: BackupImportContext): Promise<void> {
  const { tx, auth, data, organizationId, remap, newId, ref, date, dateOrNull, defaultWarehouseId } = ctx;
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
}
