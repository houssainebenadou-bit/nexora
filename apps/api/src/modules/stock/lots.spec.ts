import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  addToLot,
  consumeFefo,
  ensureLotsCoverLevels,
  isExpiredLot,
  restoreAllocations,
} from './lots';
import { OrdersService } from '../orders/orders.service';
import { ProductsService } from '../products/products.service';
import { PurchasesService } from '../purchases/purchases.service';
import { StockService } from './stock.service';
import { validateImportRow } from '../products/products.dto';

const ORG = 'org-1';
/**
 * RLS fake for PrismaService.withOrganization: runs the callback
 * with a client merging the prisma fake and the tx fake delegate by
 * delegate. When both fakes define the same method, the call goes
 * to whichever mock the test configured (tx wins when both are
 * configured), so existing assertions on prisma.* / tx.* keep
 * recording the calls they always did. Without a tx fake the
 * callback receives the prisma fake itself.
 */
function withOrganizationFake(getPrisma: () => any, tx?: any) {
  return jest.fn(
    async (_organizationId: string, fn: (t: any) => unknown) => {
      const prisma = getPrisma();
      if (!tx) return fn(prisma);
      const merged: Record<string, any> = { ...prisma };
      for (const [key, delegate] of Object.entries<any>(tx)) {
        const base = prisma[key] ?? {};
        const combined: Record<string, any> = { ...base, ...delegate };
        for (const [method, txFn] of Object.entries<any>(delegate)) {
          const prismaFn = base[method];
          if (
            typeof txFn === 'function' &&
            typeof prismaFn === 'function' &&
            txFn !== prismaFn
          ) {
            combined[method] = jest.fn((...args: any[]) => {
              const txConfigured =
                txFn.getMockImplementation?.() !== undefined;
              const prismaConfigured =
                prismaFn.getMockImplementation?.() !== undefined;
              const target =
                txConfigured || !prismaConfigured ? txFn : prismaFn;
              return target(...args);
            });
          }
        }
        merged[key] = combined;
      }
      return fn(merged);
    },
  );
}

const DAY = 86_400_000;
const daysFromNow = (n: number) => {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) +
      n * DAY,
  );
};

interface FakeLot {
  id: string;
  organizationId: string;
  productId: string;
  warehouseId: string;
  lotNumber: string;
  expiryDate: Date | null;
  quantity: number;
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

function matches(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ('gt' in c) return (value as number) > (c.gt as number);
      if ('gte' in c) return (value as number) >= (c.gte as number);
      if ('not' in c) return c.not === null ? value !== null : value !== c.not;
      return true;
    }
    if (cond instanceof Date && value instanceof Date) {
      return cond.getTime() === value.getTime();
    }
    return value === cond;
  });
}

/** In-memory Lot delegate honouring the where/data shapes lots.ts uses. */
function makeLotDelegate(seed: Partial<FakeLot>[] = []) {
  let seq = 0;
  const rows: FakeLot[] = seed.map((lot) => ({
    id: lot.id ?? `lot-${++seq}`,
    organizationId: ORG,
    productId: 'p1',
    warehouseId: 'wh-main',
    lotNumber: 'LEGACY',
    expiryDate: null,
    quantity: 0,
    receivedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...lot,
  }));
  const applyData = (row: FakeLot, data: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(data)) {
      if (
        value !== null &&
        typeof value === 'object' &&
        !(value instanceof Date)
      ) {
        const op = value as { increment?: number; decrement?: number };
        if (op.increment !== undefined) {
          (row as unknown as Record<string, number>)[key] += op.increment;
        } else if (op.decrement !== undefined) {
          (row as unknown as Record<string, number>)[key] -= op.decrement;
        }
      } else {
        (row as unknown as Record<string, unknown>)[key] = value;
      }
    }
  };
  return {
    rows,
    findMany: jest.fn(async ({ where }: never) =>
      rows.filter((r) => matches(r as never, where as never)),
    ),
    findFirst: jest.fn(async ({ where }: never) =>
      rows.find((r) => matches(r as never, where as never)) ?? null,
    ),
    create: jest.fn(async ({ data }: never) => {
      const row = {
        id: `lot-${++seq}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...(data as object),
      } as FakeLot;
      rows.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: never) => {
      const row = rows.find((r) => r.id === (where as { id: string }).id)!;
      applyData(row, data as Record<string, unknown>);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }: never) => {
      const found = rows.filter((r) => matches(r as never, where as never));
      found.forEach((row) => applyData(row, data as Record<string, unknown>));
      return { count: found.length };
    }),
    deleteMany: jest.fn(async ({ where }: never) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i] as never, where as never)) rows.splice(i, 1);
      }
      return { count: before - rows.length };
    }),
  };
}

const lotSum = (delegate: ReturnType<typeof makeLotDelegate>, warehouseId = 'wh-main') =>
  delegate.rows
    .filter((r) => r.warehouseId === warehouseId)
    .reduce((sum, r) => sum + r.quantity, 0);

describe('lots primitives', () => {
  it('expiry is date-only: sellable on the expiry date, expired the day after', () => {
    expect(isExpiredLot(daysFromNow(0))).toBe(false);
    expect(isExpiredLot(daysFromNow(-1))).toBe(true);
    expect(isExpiredLot(null)).toBe(false);
  });

  it('addToLot merges same lotNumber+expiry and defaults to LEGACY', async () => {
    const lot = makeLotDelegate();
    const db = { lot };
    await addToLot(db, { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 5, lotNumber: 'A', expiryDate: daysFromNow(30) });
    await addToLot(db, { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 3, lotNumber: 'A', expiryDate: daysFromNow(30) });
    await addToLot(db, { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 2 });
    expect(lot.rows).toHaveLength(2);
    expect(lot.rows.find((r) => r.lotNumber === 'A')?.quantity).toBe(8);
    expect(lot.rows.find((r) => r.lotNumber === 'LEGACY')?.quantity).toBe(2);
  });

  it('consumeFefo takes earliest expiry first, no-expiry last', async () => {
    const lot = makeLotDelegate([
      { id: 'legacy', lotNumber: 'LEGACY', expiryDate: null, quantity: 10 },
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 4 },
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 3 },
    ]);
    const allocations = await consumeFefo(
      { lot },
      { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 6 },
    );
    expect(allocations.map((a) => [a.lotNumber, a.quantity])).toEqual([
      ['A', 3],
      ['B', 3],
    ]);
    expect(lot.rows.find((r) => r.id === 'legacy')?.quantity).toBe(10);
    expect(lotSum(lot)).toBe(11);
  });

  it('blocks when FEFO would need expired quantity, changing nothing', async () => {
    const lot = makeLotDelegate([
      { id: 'expired', lotNumber: 'OLD', expiryDate: daysFromNow(-2), quantity: 5 },
      { id: 'fresh', lotNumber: 'NEW', expiryDate: daysFromNow(60), quantity: 5 },
    ]);
    await expect(
      consumeFefo(
        { lot },
        { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 3, productLabel: '"Café" (CAF-001)' },
      ),
    ).rejects.toThrow(/Expired lot "OLD"/);
    expect(lotSum(lot)).toBe(10); // untouched

    // allowExpired (transfer / count write-off) consumes it.
    const allocations = await consumeFefo(
      { lot },
      { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 3, allowExpired: true },
    );
    expect(allocations[0].lotNumber).toBe('OLD');
    expect(lotSum(lot)).toBe(7);
  });

  it('restoreAllocations puts quantity back into the original lots', async () => {
    const lot = makeLotDelegate([
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 0 },
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 1 },
    ]);
    await restoreAllocations(
      { lot },
      {
        organizationId: ORG,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: 5,
        allocations: [
          { lotId: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10).toISOString(), quantity: 3 },
          { lotId: 'future', lotNumber: 'B', expiryDate: daysFromNow(90).toISOString(), quantity: 2 },
        ],
      },
    );
    expect(lot.rows.find((r) => r.id === 'soon')?.quantity).toBe(3);
    expect(lot.rows.find((r) => r.id === 'future')?.quantity).toBe(3);
    // No recorded allocations -> LEGACY fallback.
    await restoreAllocations(
      { lot },
      { organizationId: ORG, productId: 'p1', warehouseId: 'wh-main', quantity: 2, allocations: null },
    );
    expect(lot.rows.find((r) => r.lotNumber === 'LEGACY')?.quantity).toBe(2);
  });

  it('ensureLotsCoverLevels creates LEGACY lots and trims drift', async () => {
    const lot = makeLotDelegate([
      { id: 'a', lotNumber: 'A', expiryDate: daysFromNow(30), quantity: 20 },
    ]);
    const db = {
      lot,
      stockLevel: {
        findMany: jest.fn().mockResolvedValue([
          { warehouseId: 'wh-main', quantity: 12 },
          { warehouseId: 'wh-2', quantity: 4 },
        ]),
      },
    };
    await ensureLotsCoverLevels(db, ORG, 'p1');
    expect(lotSum(lot, 'wh-main')).toBe(12);
    expect(lotSum(lot, 'wh-2')).toBe(4);
    expect(lot.rows.find((r) => r.warehouseId === 'wh-2')?.lotNumber).toBe('LEGACY');
  });
});

const warehouseRow = {
  id: 'wh-main',
  organizationId: ORG,
  name: 'Main warehouse',
  isDefault: true,
  archivedAt: null,
};

describe('orders with lots', () => {
  function makeOrderTx(lot: ReturnType<typeof makeLotDelegate>) {
    const tx = {
      customer: { findFirst: jest.fn().mockResolvedValue({ id: 'cu1', name: 'Sara', archivedAt: null }) },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', name: 'Café', sku: 'CAF-001', unitPrice: '145.00', costPrice: '92.00', stock: 10, archivedAt: null, trackLots: true },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      salesOrder: {
        create: jest.fn(async ({ data }: never) => ({
          id: 'order-12345678',
          customerId: 'cu1',
          customerName: 'Sara',
          warehouseId: 'wh-main',
          status: 'CONFIRMED',
          total: (data as { total: string }).total,
          createdAt: new Date(),
          items: (data as { items: { create: object[] } }).items.create.map(
            (item, i) => ({ id: `item-${i}`, ...item }),
          ),
        })),
        findFirst: jest.fn(),
        findFirstOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      warehouse: { findFirst: jest.fn().mockResolvedValue(warehouseRow), create: jest.fn(), update: jest.fn() },
      stockLevel: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
      },
      lot,
    };
    const prisma = {
      salesOrder: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    return { service: new OrdersService(prisma as never), tx };
  }

  it('sale consumes FEFO and records allocations on the line', async () => {
    const lot = makeLotDelegate([
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 4 },
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 6 },
    ]);
    const { service } = makeOrderTx(lot);
    const { order } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k1',
      items: [{ productId: 'p1', quantity: 5 }],
    });
    expect(order.items[0].lotAllocations).toEqual([
      { lotId: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10).toISOString(), quantity: 4 },
      { lotId: 'future', lotNumber: 'B', expiryDate: daysFromNow(90).toISOString(), quantity: 1 },
    ]);
    expect(lotSum(lot)).toBe(5);
  });

  it('sale is blocked when FEFO needs expired stock', async () => {
    const lot = makeLotDelegate([
      { id: 'expired', lotNumber: 'OLD', expiryDate: daysFromNow(-1), quantity: 8 },
      { id: 'fresh', lotNumber: 'NEW', expiryDate: daysFromNow(90), quantity: 2 },
    ]);
    const { service, tx } = makeOrderTx(lot);
    await expect(
      service.create(ORG, {
        customerId: 'cu1',
        idempotencyKey: 'k2',
        items: [{ productId: 'p1', quantity: 1 }],
      }),
    ).rejects.toThrow(/Expired lot "OLD".*cannot be sold/);
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
    expect(lotSum(lot)).toBe(10);
  });

  it('cancel restores the original lots', async () => {
    const lot = makeLotDelegate([
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 0 },
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 5 },
    ]);
    const { service, tx } = makeOrderTx(lot);
    const existing = {
      id: 'order-1',
      organizationId: ORG,
      customerId: 'cu1',
      customerName: 'Sara',
      warehouseId: 'wh-main',
      status: 'CONFIRMED',
      total: '725.00',
      createdAt: new Date(),
      items: [
        {
          id: 'i1', productId: 'p1', productName: 'Café', sku: 'CAF-001',
          unitPrice: '145.00', costPrice: '92.00', quantity: 5, lineTotal: '725.00',
          lotAllocations: [
            { lotId: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10).toISOString(), quantity: 4 },
            { lotId: 'future', lotNumber: 'B', expiryDate: daysFromNow(90).toISOString(), quantity: 1 },
          ],
        },
      ],
    };
    tx.salesOrder.findFirst.mockResolvedValue(existing);
    tx.salesOrder.findFirstOrThrow.mockResolvedValue({ ...existing, status: 'CANCELLED' });
    await service.cancel(ORG, 'order-1');
    expect(lot.rows.find((r) => r.id === 'soon')?.quantity).toBe(4);
    expect(lot.rows.find((r) => r.id === 'future')?.quantity).toBe(6);
  });
});

describe('stock transfer / count with lots', () => {
  function makeStock(lot: ReturnType<typeof makeLotDelegate>) {
    const levels = new Map([['wh-main', 10], ['wh-2', 0]]);
    const tx = {
      product: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p1', name: 'Café', sku: 'CAF-001', archivedAt: null, trackLots: true }),
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', name: 'Café', sku: 'CAF-001', archivedAt: null, trackLots: true }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      warehouse: {
        findFirst: jest.fn(async ({ where }: never) => {
          const id = (where as { id?: string }).id;
          return id === 'wh-2'
            ? { ...warehouseRow, id: 'wh-2', name: 'Secondary', isDefault: false }
            : warehouseRow;
        }),
        create: jest.fn(),
        update: jest.fn(),
      },
      stockLevel: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(async ({ where }: never) => ({
          quantity: levels.get((where as { productId_warehouseId: { warehouseId: string } }).productId_warehouseId.warehouseId) ?? 0,
        })),
        findMany: jest.fn().mockResolvedValue([{ productId: 'p1', quantity: 10 }]),
      },
      stockMovement: { create: jest.fn(), createMany: jest.fn() },
      lot,
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    return { service: new StockService(prisma as never), tx };
  }

  it('transfer moves FEFO lots preserving lotNumber/expiry', async () => {
    const lot = makeLotDelegate([
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 4 },
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 6 },
    ]);
    const { service } = makeStock(lot);
    await service.transfer(ORG, {
      productId: 'p1',
      fromWarehouseId: 'wh-main',
      toWarehouseId: 'wh-2',
      quantity: 5,
    });
    expect(lotSum(lot, 'wh-main')).toBe(5);
    expect(lotSum(lot, 'wh-2')).toBe(5);
    const moved = lot.rows.filter((r) => r.warehouseId === 'wh-2');
    expect(moved.map((r) => [r.lotNumber, r.quantity]).sort()).toEqual([
      ['A', 4],
      ['B', 1],
    ]);
    expect(moved.find((r) => r.lotNumber === 'A')?.expiryDate?.getTime()).toBe(
      daysFromNow(10).getTime(),
    );
  });

  it('count shortage writes off FEFO (expired allowed), surplus goes to LEGACY', async () => {
    const lot = makeLotDelegate([
      { id: 'expired', lotNumber: 'OLD', expiryDate: daysFromNow(-3), quantity: 4 },
      { id: 'fresh', lotNumber: 'NEW', expiryDate: daysFromNow(90), quantity: 6 },
    ]);
    const { service } = makeStock(lot);
    // Counted 6 of 10: shortage 4 = the expired lot.
    await service.countApply(ORG, {
      warehouseId: 'wh-main',
      lines: [{ productId: 'p1', countedQty: 6 }],
    });
    expect(lot.rows.find((r) => r.id === 'expired')?.quantity).toBe(0);
    expect(lotSum(lot)).toBe(6);

    const surplus = makeLotDelegate([
      { id: 'fresh', lotNumber: 'NEW', expiryDate: daysFromNow(90), quantity: 10 },
    ]);
    const second = makeStock(surplus);
    await second.service.countApply(ORG, {
      warehouseId: 'wh-main',
      lines: [{ productId: 'p1', countedQty: 13 }],
    });
    expect(surplus.rows.find((r) => r.lotNumber === 'LEGACY')?.quantity).toBe(3);
    expect(lotSum(surplus)).toBe(13);
  });
});

describe('purchase receiving + product paths with lots', () => {
  it('receiving creates the named lot and a receipt ledger row', async () => {
    const lot = makeLotDelegate([
      { id: 'legacy', lotNumber: 'LEGACY', expiryDate: null, quantity: 2 },
    ]);
    const tx = {
      purchaseOrder: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'po-1',
          organizationId: ORG,
          supplierId: 's1',
          supplierName: 'Atlas',
          status: 'APPROVED',
          total: '920.00',
          createdById: 'u1',
          items: [
            { id: 'poi-1', productId: 'p1', productName: 'Café', sku: 'CAF-001', quantity: 10, receivedQty: 0, unitCost: '92.00', lineTotal: '920.00' },
          ],
        }),
        findFirstOrThrow: jest.fn().mockResolvedValue({
          id: 'po-1', organizationId: ORG, supplierId: 's1', supplierName: 'Atlas',
          status: 'RECEIVED', total: '920.00', createdById: 'u1', createdAt: new Date(),
          items: [{ id: 'poi-1', productId: 'p1', productName: 'Café', sku: 'CAF-001', quantity: 10, receivedQty: 10, unitCost: '92.00', lineTotal: '920.00' }],
        }),
        update: jest.fn(),
      },
      purchaseOrderItem: { update: jest.fn() },
      product: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p1', stock: 2, costPrice: '90.00', trackLots: true }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      warehouse: { findFirst: jest.fn().mockResolvedValue(warehouseRow), create: jest.fn(), update: jest.fn() },
      stockLevel: { upsert: jest.fn(), updateMany: jest.fn() },
      stockMovement: { create: jest.fn() },
      purchaseReceipt: { create: jest.fn() },
      lot,
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    const service = new PurchasesService(prisma as never);
    await service.receive(
      { userId: 'u1', organizationId: ORG, role: 'MEMBER' },
      'po-1',
      {
        lines: [
          { itemId: 'poi-1', quantity: 6, lotNumber: 'C', expiryDate: daysFromNow(45).toISOString() },
          { itemId: 'poi-1', quantity: 4, lotNumber: 'D', expiryDate: daysFromNow(120).toISOString() },
        ],
      },
    );
    expect(lot.rows.find((r) => r.lotNumber === 'C')?.quantity).toBe(6);
    expect(lot.rows.find((r) => r.lotNumber === 'D')?.quantity).toBe(4);
    expect(lotSum(lot)).toBe(12);
    expect(tx.purchaseReceipt.create).toHaveBeenCalledTimes(2);
    expect(tx.purchaseReceipt.create.mock.calls[0][0].data).toMatchObject({
      purchaseOrderId: 'po-1',
      quantity: 6,
      total: '552.00',
    });
  });

  it('manual out movement is blocked for expired lots; inbound merges named lot', async () => {
    const lot = makeLotDelegate([
      { id: 'expired', lotNumber: 'OLD', expiryDate: daysFromNow(-1), quantity: 5 },
    ]);
    const tx = {
      product: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p1', name: 'Café', sku: 'CAF-001', archivedAt: null, trackLots: true }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'p1', organizationId: ORG, name: 'Café', sku: 'CAF-001',
          unitPrice: '145.00', costPrice: '92.00', taxRate: 10, stock: 5,
          reorderLevel: 6, trackLots: true, categoryId: null, category: null,
          stockLevels: [], archivedAt: null, createdAt: new Date(),
        }),
      },
      warehouse: { findFirst: jest.fn().mockResolvedValue(warehouseRow), create: jest.fn(), update: jest.fn() },
      stockLevel: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), upsert: jest.fn() },
      stockMovement: { create: jest.fn() },
      lot,
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    const service = new ProductsService(prisma as never);
    await expect(
      service.moveStock(ORG, 'p1', { quantity: -1, reason: 'manual out' }),
    ).rejects.toThrow(/Expired lot "OLD"/);
    await service.moveStock(ORG, 'p1', {
      quantity: 4,
      reason: 'delivery',
      lotNumber: 'NEW',
      expiryDate: daysFromNow(60).toISOString(),
    });
    expect(lot.rows.find((r) => r.lotNumber === 'NEW')?.quantity).toBe(4);
  });

  it('enabling trackLots creates LEGACY lots; disabling blocked by expiry lots', async () => {
    const lot = makeLotDelegate();
    const productRow = {
      id: 'p1', organizationId: ORG, name: 'Café', sku: 'CAF-001',
      unitPrice: '145.00', costPrice: '92.00', taxRate: 10, stock: 9,
      reorderLevel: 6, trackLots: false, categoryId: null, category: null,
      stockLevels: [], archivedAt: null, createdAt: new Date(),
    };
    const tx = {
      product: {
        update: jest.fn(async ({ data }: never) => ({ ...productRow, ...(data as object) })),
      },
      stockLevel: {
        findMany: jest.fn().mockResolvedValue([
          { warehouseId: 'wh-main', quantity: 6 },
          { warehouseId: 'wh-2', quantity: 3 },
        ]),
      },
      lot,
    };
    const prisma = {
      product: {
        findFirst: jest.fn().mockResolvedValue(productRow),
        update: jest.fn(),
      },
      category: { findFirst: jest.fn() },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    const service = new ProductsService(prisma as never);
    const enabled = await service.update(ORG, 'p1', { trackLots: true });
    expect(enabled.trackLots).toBe(true);
    expect(lotSum(lot, 'wh-main')).toBe(6);
    expect(lotSum(lot, 'wh-2')).toBe(3);
    expect(lot.rows.every((r) => r.lotNumber === 'LEGACY' && !r.expiryDate)).toBe(true);

    // Now an expiry lot holds stock: disabling must be refused.
    lot.rows.push({
      id: 'exp', organizationId: ORG, productId: 'p1', warehouseId: 'wh-main',
      lotNumber: 'A', expiryDate: daysFromNow(30), quantity: 2,
      receivedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
    });
    prisma.product.findFirst.mockResolvedValue({ ...productRow, trackLots: true });
    await expect(
      service.update(ORG, 'p1', { trackLots: false }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // With expiry lots at zero, disabling succeeds and drops lots.
    lot.rows.find((r) => r.id === 'exp')!.quantity = 0;
    const disabled = await service.update(ORG, 'p1', { trackLots: false });
    expect(disabled.trackLots).toBe(false);
    expect(lot.rows).toHaveLength(0);
  });

  it('listLots is tenant-scoped and FEFO-ordered with expiry flags', async () => {
    const lot = makeLotDelegate([
      { id: 'future', lotNumber: 'B', expiryDate: daysFromNow(90), quantity: 6 },
      { id: 'soon', lotNumber: 'A', expiryDate: daysFromNow(10), quantity: 4 },
      { id: 'old', lotNumber: 'OLD', expiryDate: daysFromNow(-1), quantity: 1 },
    ]);
    const prisma = {
      product: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', trackLots: true }) },
      warehouse: { findFirst: jest.fn().mockResolvedValue({ id: 'wh-main' }) },
      lot: {
        findMany: jest.fn(async () =>
          lot.rows.map((r) => ({ ...r, warehouse: { name: 'Main warehouse' } })),
        ),
      },
      withOrganization: withOrganizationFake(() => prisma),
    };
    const service = new ProductsService(prisma as never);
    const lots = await service.listLots(ORG, 'p1');
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG,
      expect.any(Function),
    );
    expect(lots.map((l) => l.lotNumber)).toEqual(['OLD', 'A', 'B']);
    expect(lots[0]).toMatchObject({ expired: true, warehouseName: 'Main warehouse' });
    expect(lots[1]).toMatchObject({ expiringSoon: true, daysUntilExpiry: 10 });

    prisma.product.findFirst.mockResolvedValue(null);
    await expect(service.listLots('org-2', 'p1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('CSV import rows accept lot columns and imply trackLots', () => {
    const ok = validateImportRow({
      name: 'Café', sku: 'CAF-001', unitPrice: 145, initialStock: 10,
      lotNumber: 'A', expiryDate: '2027-01-01',
    });
    expect(ok).toMatchObject({
      row: { trackLots: true, lotNumber: 'A', expiryDate: '2027-01-01' },
    });
    const bad = validateImportRow({
      name: 'Café', sku: 'CAF-001', unitPrice: 145,
      trackLots: false, lotNumber: 'A',
    });
    expect(bad).toMatchObject({ error: expect.stringMatching(/trackLots/) });
    const csvBool = validateImportRow({
      name: 'Café', sku: 'CAF-001', unitPrice: 145, trackLots: 'true',
    });
    expect(csvBool).toMatchObject({ row: { trackLots: true } });
  });
});
