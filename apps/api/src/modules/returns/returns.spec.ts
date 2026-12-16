import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { BackupService, validateBackup } from '../backup/backup.service';
import { AuthContext, PERMISSIONS_KEY, hasPermission } from '../common/common';
import { ExpensesService } from '../expenses/expenses.service';
import { OrdersService } from '../orders/orders.service';
import { ReportsService } from '../reports/reports.service';
import { CustomerReturnsController } from './returns.controller';
import { generateCustomerReturnPdf } from './returns.pdf';
import {
  CustomerReturnsService,
  apportionReturnLots,
} from './returns.service';

const YEAR = new Date().getUTCFullYear();
const member: AuthContext = { userId: 'user-1', organizationId: 'org-1', role: 'MEMBER' };
const admin: AuthContext = { ...member, role: 'ADMIN' };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('gte' in cond && !(value >= cond.gte)) return false;
      if ('lte' in cond && !(value <= cond.lte)) return false;
      if ('gt' in cond && !(value > cond.gt)) return false;
      if ('not' in cond && value === cond.not) return false;
      if ('in' in cond && !cond.in.includes(value)) return false;
      return true;
    }
    if (cond instanceof Date || value instanceof Date) {
      return (
        cond !== null &&
        value !== null &&
        new Date(cond as Date).getTime() === new Date(value as Date).getTime()
      );
    }
    return value === cond;
  });
}

function applyData(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === 'object' && 'increment' in value) {
      row[key] += value.increment;
    } else if (
      value !== null &&
      typeof value === 'object' &&
      'decrement' in value
    ) {
      row[key] -= value.decrement;
    } else {
      row[key] = value;
    }
  }
}

/** Stateful fake Prisma with transaction snapshot/rollback. */
function make() {
  let state = {
    organization: {
      id: 'org-1',
      name: 'Demo SARL',
      legalName: 'Demo SARL',
      ice: '001234567000089',
      taxId: '12345678',
      rc: 'RC 1',
      address: 'Zone industrielle',
      phone: '+212500000000',
    },
    warehouses: [
      { id: 'wh-main', organizationId: 'org-1', name: 'Main warehouse', isDefault: true, archivedAt: null, createdAt: new Date() },
      { id: 'wh-other-org', organizationId: 'org-2', name: 'Other', isDefault: true, archivedAt: null, createdAt: new Date() },
    ] as Row[],
    products: [
      { id: 'p1', organizationId: 'org-1', name: 'Laptop Pro', sku: 'LAP-001', taxRate: 20, trackLots: false, stock: 5 },
      { id: 'p2', organizationId: 'org-1', name: 'Souris', sku: 'MOU-002', taxRate: 20, trackLots: false, stock: 7 },
      { id: 'p3', organizationId: 'org-1', name: 'Café 1kg', sku: 'CAF-001', taxRate: 10, trackLots: true, stock: 8 },
    ] as Row[],
    levels: [
      { id: 'sl1', organizationId: 'org-1', productId: 'p1', warehouseId: 'wh-main', quantity: 5 },
      { id: 'sl2', organizationId: 'org-1', productId: 'p2', warehouseId: 'wh-main', quantity: 7 },
      { id: 'sl3', organizationId: 'org-1', productId: 'p3', warehouseId: 'wh-main', quantity: 8 },
    ] as Row[],
    lots: [
      { id: 'lot-a', organizationId: 'org-1', productId: 'p3', warehouseId: 'wh-main', lotNumber: 'CAF-A', expiryDate: new Date('2027-01-01T00:00:00Z'), quantity: 2, receivedAt: new Date() },
      { id: 'lot-b', organizationId: 'org-1', productId: 'p3', warehouseId: 'wh-main', lotNumber: 'CAF-B', expiryDate: new Date('2027-06-01T00:00:00Z'), quantity: 6, receivedAt: new Date() },
    ] as Row[],
    movements: [] as Row[],
    order: {
      id: 'order-1',
      organizationId: 'org-1',
      customerId: 'cu1',
      customerName: 'Sara Benali',
      warehouseId: 'wh-main',
      status: 'CONFIRMED',
      total: '3509.97',
      items: [
        { id: 'i1', productId: 'p1', productName: 'Laptop Pro', sku: 'LAP-001', unitPrice: '1000.00', costPrice: '700.00', quantity: 2, lineTotal: '2000.00', lotAllocations: null },
        { id: 'i2', productId: 'p2', productName: 'Souris', sku: 'MOU-002', unitPrice: '19.99', costPrice: '10.00', quantity: 3, lineTotal: '59.97', lotAllocations: null },
        {
          id: 'i3', productId: 'p3', productName: 'Café 1kg', sku: 'CAF-001', unitPrice: '145.00', costPrice: '92.00', quantity: 10, lineTotal: '1450.00',
          lotAllocations: [
            { lotId: 'lot-a', lotNumber: 'CAF-A', expiryDate: '2027-01-01T00:00:00.000Z', quantity: 6 },
            { lotId: 'lot-b', lotNumber: 'CAF-B', expiryDate: '2027-06-01T00:00:00.000Z', quantity: 4 },
          ],
        },
      ],
      customer: { name: 'Sara Benali', email: 'sara@example.com', phone: '+212600000000', address: 'Rue 1' },
    } as Row,
    invoice: {
      id: 'inv-1',
      organizationId: 'org-1',
      orderId: 'order-1',
      number: `FAC-${YEAR}-0001`,
      status: 'ISSUED',
      issuedAt: new Date(),
      subtotalHt: '3509.97',
      totalTva: '556.99',
      totalTtc: '4066.96',
      lines: [
        { productId: 'p1', taxRate: 20 },
        { productId: 'p2', taxRate: 20 },
        { productId: 'p3', taxRate: 10 },
      ],
    } as Row | null,
    returns: [] as Row[],
    counter: 0,
    seq: 0,
  };

  const findMany = (rows: () => Row[]) =>
    jest.fn(async ({ where }: Row = {}) => rows().filter((r) => matches(r, where)));
  const findFirst = (rows: () => Row[]) =>
    jest.fn(async ({ where }: Row = {}) => rows().find((r) => matches(r, where)) ?? null);
  const updateMany = (rows: () => Row[]) =>
    jest.fn(async ({ where, data }: Row) => {
      let count = 0;
      for (const row of rows()) {
        if (matches(row, where)) {
          applyData(row, data);
          count++;
        }
      }
      return { count };
    });

  const prisma: Row = {
    salesOrder: {
      findFirst: jest.fn(async ({ where }: Row) =>
        matches(state.order, where) ? state.order : null,
      ),
    },
    organization: {
      findUnique: jest.fn(async ({ where }: Row) =>
        where.id === state.organization.id ? state.organization : null,
      ),
    },
    warehouse: {
      findFirst: findFirst(() => state.warehouses),
      create: jest.fn(async ({ data }: Row) => {
        const row = { id: `wh-${++state.seq}`, archivedAt: null, createdAt: new Date(), ...data };
        state.warehouses.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = state.warehouses.find((w) => w.id === where.id)!;
        applyData(row, data);
        return row;
      }),
    },
    invoice: {
      findFirst: jest.fn(async ({ where }: Row) =>
        state.invoice && matches(state.invoice, where) ? state.invoice : null,
      ),
      findMany: jest.fn(async ({ where }: Row = {}) =>
        state.invoice && matches(state.invoice, where) ? [state.invoice] : [],
      ),
    },
    product: {
      findMany: findMany(() => state.products),
      updateMany: updateMany(() => state.products),
    },
    stockLevel: {
      upsert: jest.fn(async ({ where, create, update }: Row) => {
        const { productId, warehouseId } = where.productId_warehouseId;
        const existing = state.levels.find(
          (l) => l.productId === productId && l.warehouseId === warehouseId,
        );
        if (existing) {
          applyData(existing, update);
          return existing;
        }
        const row = { id: `sl-${++state.seq}`, ...create };
        state.levels.push(row);
        return row;
      }),
      updateMany: updateMany(() => state.levels),
      findUnique: jest.fn(async ({ where }: Row) => {
        const { productId, warehouseId } = where.productId_warehouseId;
        return (
          state.levels.find(
            (l) => l.productId === productId && l.warehouseId === warehouseId,
          ) ?? null
        );
      }),
    },
    lot: {
      findFirst: findFirst(() => state.lots),
      findMany: findMany(() => state.lots),
      updateMany: updateMany(() => state.lots),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = state.lots.find((l) => l.id === where.id)!;
        applyData(row, data);
        return row;
      }),
      create: jest.fn(async ({ data }: Row) => {
        const row = { id: `lot-${++state.seq}`, ...data };
        state.lots.push(row);
        return row;
      }),
    },
    stockMovement: {
      createMany: jest.fn(async ({ data }: Row) => {
        state.movements.push(...data);
        return { count: data.length };
      }),
    },
    customerReturn: {
      findMany: findMany(() => state.returns),
      findFirst: findFirst(() => state.returns),
      findFirstOrThrow: jest.fn(async ({ where }: Row) => {
        const row = state.returns.find((r) => matches(r, where));
        if (!row) throw new Error('not found');
        return row;
      }),
      create: jest.fn(async ({ data }: Row) => {
        const { items, ...rest } = data;
        const row: Row = {
          id: `ret-${++state.seq}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          cancelledAt: null,
          ...rest,
          items: items.create.map((item: Row, i: number) => ({
            id: `reti-${state.seq}-${i}`,
            ...item,
          })),
        };
        state.returns.push(row);
        return row;
      }),
      updateMany: updateMany(() => state.returns),
    },
    customerReturnCounter: {
      upsert: jest.fn(async () => ({ lastNumber: ++state.counter })),
    },
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: Row) => unknown) => {
        const snapshot = structuredClone(state);
        try {
          return await fn(prisma);
        } catch (error) {
          state = snapshot;
          throw error;
        }
      },
    ),
  };

  const audit = { recordFor: jest.fn().mockResolvedValue(undefined) };
  const alerts = { scheduleEvaluate: jest.fn() };
  const service = new CustomerReturnsService(
    prisma as never,
    audit as never,
    alerts as never,
  );
  const level = (productId: string) =>
    state.levels.find((l) => l.productId === productId)?.quantity;
  const stock = (productId: string) =>
    state.products.find((p) => p.id === productId)?.stock;
  const lotQty = (lotNumber: string) =>
    state.lots
      .filter((l) => l.lotNumber === lotNumber)
      .reduce((sum, l) => sum + l.quantity, 0);
  return {
    service,
    prisma,
    audit,
    get state() {
      return state;
    },
    level,
    stock,
    lotQty,
  };
}

describe('CustomerReturnsService.create', () => {
  it('partial resellable return: numbering, cent rounding, restock, invoice credit', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      reason: 'Changement d’avis',
      items: [{ orderItemId: 'i2', quantity: 2 }],
    });
    expect(ret.number).toBe(`RET-${YEAR}-0001`);
    expect(ret.status).toBe('CONFIRMED');
    // 2 x 19.99 = 39.98 HT; TVA 20% = 7.996 -> 8.00; TTC 47.98.
    expect(ret.subtotalHt).toBe('39.98');
    expect(ret.totalTva).toBe('8.00');
    expect(ret.totalTtc).toBe('47.98');
    expect(ret.items[0]).toMatchObject({
      orderItemId: 'i2',
      productId: 'p2',
      condition: 'RESELLABLE',
      quantity: 2,
      unitPrice: '19.99',
      costPrice: '10.00',
      taxRate: 20,
      lineHt: '39.98',
      lineTva: '8.00',
      lineTtc: '47.98',
    });
    expect(ret.warehouseId).toBe('wh-main');
    expect(ret.invoiceId).toBe('inv-1');
    expect(ret.invoiceNumber).toBe(`FAC-${YEAR}-0001`);
    expect(ret.credit).toMatchObject({
      invoiceTotalTtc: '4066.96',
      creditAmountTtc: '47.98',
      totalCreditsTtc: '47.98',
      remainingBalanceTtc: '4018.98',
      excessCreditTtc: '0.00',
    });
    // Issued invoice is never mutated.
    expect(ctx.state.invoice?.totalTtc).toBe('4066.96');
    // Stock invariant: level and cached total both +2.
    expect(ctx.level('p2')).toBe(9);
    expect(ctx.stock('p2')).toBe(9);
    expect(ctx.state.movements).toEqual([
      expect.objectContaining({
        productId: 'p2',
        warehouseId: 'wh-main',
        quantity: 2,
        reason: `Customer return RET-${YEAR}-0001`,
      }),
    ]);
    expect(ctx.audit.recordFor).toHaveBeenCalledWith(
      member,
      'org-1',
      'customer_return.create',
      'customer_return',
      ret.id,
      expect.objectContaining({ number: ret.number }),
      // Audit row is written inside the org-scoped transaction.
      ctx.prisma,
    );
  });

  it('rejects over-returns across successive confirmed returns', async () => {
    const ctx = make();
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [{ orderItemId: 'i2', quantity: 4 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 2 }],
    });
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [
          { orderItemId: 'i2', quantity: 1, condition: 'RESELLABLE' },
          { orderItemId: 'i2', quantity: 1, condition: 'DAMAGED' },
        ],
      }),
    ).rejects.toThrow(/already returned/);
    // The failed attempts changed no stock (only the +2 restock).
    expect(ctx.stock('p2')).toBe(9);
    expect(ctx.state.returns).toHaveLength(1);
  });

  it('damaged lines are written off, never restocked (zero-qty ledger row)', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i1', quantity: 1, condition: 'DAMAGED' }],
    });
    expect(ret.totalTtc).toBe('1200.00');
    expect(ctx.level('p1')).toBe(5);
    expect(ctx.stock('p1')).toBe(5);
    expect(ctx.state.movements).toEqual([
      expect.objectContaining({
        productId: 'p1',
        quantity: 0,
        reason: expect.stringContaining('damaged write-off'),
      }),
    ]);
  });

  it('validates order status, quantities, lines and tenant scope', async () => {
    const ctx = make();
    await expect(
      ctx.service.create({ ...member, organizationId: 'org-2' }, {
        orderId: 'order-1',
        items: [{ orderItemId: 'i2', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        warehouseId: 'wh-other-org',
        items: [{ orderItemId: 'i2', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [{ orderItemId: 'i2', quantity: 0 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [{ orderItemId: 'i2', quantity: 1.5 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [{ orderItemId: 'nope', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      ctx.service.create(member, { orderId: 'order-1', items: [{} as never] }),
    ).rejects.toBeInstanceOf(BadRequestException);

    ctx.state.order.status = 'CANCELLED';
    await expect(
      ctx.service.create(member, {
        orderId: 'order-1',
        items: [{ orderItemId: 'i2', quantity: 1 }],
      }),
    ).rejects.toThrow(/confirmed orders/);
    ctx.state.order.status = 'CONFIRMED';

    // productId fallback resolves the unique order line.
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ productId: 'p2', quantity: 1 }],
    });
    expect(ret.items[0].orderItemId).toBe('i2');
  });

  it('get/list are tenant-scoped', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 1 }],
    });
    await expect(ctx.service.get('org-2', ret.id as string)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((await ctx.service.list('org-2')).items).toEqual([]);
    const page = await ctx.service.list('org-1', { status: 'CONFIRMED' });
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(1);
    expect(page.hasMore).toBe(false);
    expect(page.items[0].credit?.remainingBalanceTtc).toBe('4042.97');
  });
});

describe('CustomerReturnsService RLS scoping', () => {
  it('creates inside withOrganization with Serializable isolation', async () => {
    const ctx = make();
    await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 1 }],
    });
    expect(ctx.prisma.withOrganization).toHaveBeenCalledWith(
      'org-1',
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });
});

describe('lot restore', () => {
  it('restores original lots proportionally across partial returns', async () => {
    const ctx = make();
    const first = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i3', quantity: 5 }],
    });
    // Sold 6 from CAF-A + 4 from CAF-B; returning 5 -> 3 + 2.
    expect(first.items[0].lotAllocations).toEqual([
      expect.objectContaining({ lotNumber: 'CAF-A', quantity: 3 }),
      expect.objectContaining({ lotNumber: 'CAF-B', quantity: 2 }),
    ]);
    expect(ctx.lotQty('CAF-A')).toBe(5);
    expect(ctx.lotQty('CAF-B')).toBe(8);
    expect(ctx.level('p3')).toBe(13);
    expect(ctx.stock('p3')).toBe(13);
    // TVA from the invoice line (10%): 5 x 145 = 725 HT, 72.50 TVA.
    expect(first.subtotalHt).toBe('725.00');
    expect(first.totalTva).toBe('72.50');

    const second = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i3', quantity: 5 }],
    });
    expect(second.items[0].lotAllocations).toEqual([
      expect.objectContaining({ lotNumber: 'CAF-A', quantity: 3 }),
      expect.objectContaining({ lotNumber: 'CAF-B', quantity: 2 }),
    ]);
    expect(ctx.lotQty('CAF-A')).toBe(8);
    expect(ctx.lotQty('CAF-B')).toBe(10);
    expect(ctx.level('p3')).toBe(18);
    expect(ctx.stock('p3')).toBe(18);
  });

  it('apportionment: largest remainder, return lot when no allocations recorded', () => {
    const sold = [
      { lotId: 'a', lotNumber: 'A', expiryDate: null, quantity: 6 },
      { lotId: 'b', lotNumber: 'B', expiryDate: null, quantity: 4 },
    ];
    expect(
      apportionReturnLots({
        soldAllocations: sold,
        soldQuantity: 10,
        alreadyRestored: [],
        quantity: 1,
        returnNumber: 'RET-2026-0001',
      }),
    ).toEqual([expect.objectContaining({ lotNumber: 'A', quantity: 1 })]);
    expect(
      apportionReturnLots({
        soldAllocations: null,
        soldQuantity: 4,
        alreadyRestored: [],
        quantity: 2,
        returnNumber: 'RET-2026-0009',
      }),
    ).toEqual([
      { lotId: null, lotNumber: 'RET-2026-0009', expiryDate: null, quantity: 2 },
    ]);
  });
});

describe('CustomerReturnsService.cancel', () => {
  it('reverses restock + lots exactly once; double-cancel is a no-op', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [
        { orderItemId: 'i2', quantity: 2 },
        { orderItemId: 'i3', quantity: 5 },
      ],
    });
    expect(ctx.stock('p2')).toBe(9);
    expect(ctx.stock('p3')).toBe(13);

    const cancelled = await ctx.service.cancel(admin, ret.id as string);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(cancelled.credit).toMatchObject({
      creditAmountTtc: '0.00',
      totalCreditsTtc: '0.00',
      remainingBalanceTtc: '4066.96',
    });
    expect(ctx.level('p2')).toBe(7);
    expect(ctx.stock('p2')).toBe(7);
    expect(ctx.level('p3')).toBe(8);
    expect(ctx.stock('p3')).toBe(8);
    expect(ctx.lotQty('CAF-A')).toBe(2);
    expect(ctx.lotQty('CAF-B')).toBe(6);
    const movementsAfterCancel = ctx.state.movements.length;
    expect(ctx.state.movements).toContainEqual(
      expect.objectContaining({
        productId: 'p2',
        quantity: -2,
        reason: `Cancelled customer return ${ret.number}`,
      }),
    );

    const again = await ctx.service.cancel(admin, ret.id as string);
    expect(again.status).toBe('CANCELLED');
    expect(ctx.state.movements).toHaveLength(movementsAfterCancel);
    expect(ctx.stock('p2')).toBe(7);

    // A cancelled return frees its quantities for a new return.
    const reReturn = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 3 }],
    });
    expect(reReturn.status).toBe('CONFIRMED');
    expect(ctx.audit.recordFor).toHaveBeenCalledWith(
      admin,
      'org-1',
      'customer_return.cancel',
      'customer_return',
      ret.id,
      expect.objectContaining({ number: ret.number }),
      ctx.prisma,
    );
  });

  it('fails (and stays CONFIRMED) when restocked units are gone', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 2 }],
    });
    // Simulate the restocked mice being sold again.
    ctx.state.levels.find((l) => l.productId === 'p2')!.quantity = 1;
    ctx.state.products.find((p) => p.id === 'p2')!.stock = 1;
    await expect(ctx.service.cancel(admin, ret.id as string)).rejects.toThrow(
      /no longer available/,
    );
    const after = await ctx.service.get('org-1', ret.id as string);
    expect(after.status).toBe('CONFIRMED');
    expect(ctx.stock('p2')).toBe(1);
  });

  it('cancel is tenant-scoped (404 cross-tenant)', async () => {
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 1 }],
    });
    await expect(
      ctx.service.cancel({ ...admin, organizationId: 'org-2' }, ret.id as string),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('returns RBAC', () => {
  it('MEMBER+ create, ADMIN+ cancel, VIEWER read-only', () => {
    expect(hasPermission('VIEWER', 'returns:create')).toBe(false);
    expect(hasPermission('VIEWER', 'returns:cancel')).toBe(false);
    expect(hasPermission('VIEWER', 'read')).toBe(true);
    expect(hasPermission('MEMBER', 'returns:create')).toBe(true);
    expect(hasPermission('MEMBER', 'returns:cancel')).toBe(false);
    expect(hasPermission('ADMIN', 'returns:cancel')).toBe(true);
    expect(hasPermission('OWNER', 'returns:cancel')).toBe(true);
  });

  it('every route declares its permission (fail-closed)', () => {
    const perms = (method: string) =>
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        (CustomerReturnsController.prototype as Row)[method],
      );
    expect(perms('list')).toEqual(['read']);
    expect(perms('create')).toEqual(['returns:create']);
    expect(perms('get')).toEqual(['read']);
    expect(perms('cancel')).toEqual(['returns:cancel']);
    // PDF carries the full customer snapshot: MEMBER+ (finance:read).
    expect(perms('pdf')).toEqual(['finance:read']);
  });
});

describe('credit note PDF', () => {
  it('renders fr/en buffers and a safe filename', async () => {
    for (const locale of ['fr', 'en'] as const) {
      const buffer = await generateCustomerReturnPdf(
        {
          number: `RET-${YEAR}-0001`,
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          reason: 'Produit défectueux',
          invoiceNumber: `FAC-${YEAR}-0001`,
          subtotalHt: '39.98',
          totalTva: '8.00',
          totalTtc: '47.98',
          customerSnapshot: { name: 'Sara Benali' },
          orgSnapshot: { name: 'Demo SARL', ice: '001234567000089' },
          items: [
            { productName: 'Souris', sku: 'MOU-002', condition: 'RESELLABLE', quantity: 2, unitPrice: '19.99', taxRate: 20, lineHt: '39.98' },
          ],
        },
        locale,
      );
      expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(1000);
    }
    const ctx = make();
    const ret = await ctx.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i2', quantity: 1 }],
    });
    const { buffer, filename } = await ctx.service.pdf('org-1', ret.id as string, 'en');
    expect(filename).toBe(`credit-note-RET-${YEAR}-0001.pdf`);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('returns in margin + treasury', () => {
  it('margin: revenue net of returns, cost recovered only for resellable', async () => {
    const prisma = {
      salesOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'o1',
            customerId: 'cu1',
            customerName: 'Sara',
            createdAt: new Date('2026-12-10T10:00:00Z'),
            items: [
              {
                productId: 'p1',
                quantity: 2,
                lineTotal: '200.00',
                costPrice: '60.00',
                product: { categoryId: 'c1', category: { id: 'c1', name: 'Électronique' } },
              },
            ],
          },
        ]),
      },
      customerReturn: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ret-1',
            customerId: 'cu1',
            customerName: 'Sara',
            confirmedAt: new Date('2026-12-12T10:00:00Z'),
            subtotalHt: '50.00',
            totalTtc: '60.00',
            items: [
              { condition: 'RESELLABLE', quantity: 1, lineHt: '30.00', costPrice: '20.00', product: { categoryId: 'c1', category: { id: 'c1', name: 'Électronique' } } },
              { condition: 'DAMAGED', quantity: 1, lineHt: '20.00', costPrice: '15.00', product: { categoryId: 'c1', category: { id: 'c1', name: 'Électronique' } } },
            ],
          },
        ]),
      },
    };
    Object.assign(prisma, {
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
      ),
    });
    const service = new ReportsService(prisma as never);
    const report = await service.margin('org-1', {
      from: '2026-12-09T00:00:00Z',
      to: '2026-12-13T00:00:00Z',
    });
    // Revenue 200-50=150; cost 120-20 (damaged cost stays)=100.
    expect(report.totals).toMatchObject({ revenue: 150, cost: 100, margin: 50 });
    expect(report.returns).toEqual({
      count: 1,
      revenueHt: 50,
      totalTtc: 60,
      costRecovered: 20,
    });
    expect(report.byDay.find((d) => d.date === '2026-12-12')).toEqual({
      date: '2026-12-12',
      revenue: -50,
      cost: -20,
      margin: -30,
    });
    expect(prisma.customerReturn.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org-1',
      status: 'CONFIRMED',
    });
  });

  it('treasury: paid invoice -> cash refund, issued invoice -> receivables net', async () => {
    const prisma = {
      expense: { findMany: jest.fn().mockResolvedValue([
        { category: 'RENT', amount: '400.00', date: new Date('2026-12-03T00:00:00Z') },
      ]) },
      invoice: { findMany: jest.fn().mockResolvedValue([
        { orderId: 'o1', status: 'PAID', issuedAt: new Date('2026-12-05T10:00:00Z'), paidAt: new Date('2026-12-06T10:00:00Z'), subtotalHt: '1000.00', totalTtc: '1200.00' },
        { orderId: 'o2', status: 'ISSUED', issuedAt: new Date('2026-12-20T10:00:00Z'), paidAt: null, subtotalHt: '500.00', totalTtc: '600.00' },
      ]) },
      salesOrder: { findMany: jest.fn().mockResolvedValue([
        {
          createdAt: new Date('2026-12-05T09:00:00Z'),
          items: [{ quantity: 2, costPrice: '300.00', lineTotal: '1000.00' }],
        },
      ]) },
      purchaseReceipt: { findMany: jest.fn().mockResolvedValue([
        { total: '700.00', createdAt: new Date('2026-12-08T00:00:00Z') },
      ]) },
      customerReturn: { findMany: jest.fn().mockResolvedValue([
        {
          orderId: 'o1',
          confirmedAt: new Date('2026-12-10T10:00:00Z'),
          subtotalHt: '100.00',
          totalTtc: '120.00',
          items: [{ condition: 'RESELLABLE', quantity: 1, costPrice: '60.00' }],
        },
        {
          orderId: 'o2',
          confirmedAt: new Date('2026-12-21T10:00:00Z'),
          subtotalHt: '50.00',
          totalTtc: '60.00',
          items: [{ condition: 'DAMAGED', quantity: 1, costPrice: '30.00' }],
        },
      ]) },
    };
    Object.assign(prisma, {
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
      ),
    });
    const service = new ExpensesService(prisma as never);
    const summary = await service.treasurySummary('org-1', {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });
    expect(summary.invoicedRevenue).toBe(1350); // 1500 - 150 HT credits
    expect(summary.paidRevenue).toBe(1200);
    expect(summary.unpaidReceivables).toBe(540); // 600 - 60 credit
    expect(summary.salesRevenue).toBe(850); // 1000 - 150
    expect(summary.cogs).toBe(540); // 600 - 60 resellable only
    expect(summary.grossMargin).toBe(310);
    expect(summary.netProfit).toBe(-90);
    expect(summary.customerReturnsCount).toBe(2);
    expect(summary.customerReturnsHt).toBe(150);
    expect(summary.customerReturnsTtc).toBe(180);
    expect(summary.customerReturnsCostRecovered).toBe(60);
    expect(summary.customerRefunds).toBe(120); // paid invoice only
    expect(summary.cashPositionEstimate).toBe(-20); // 1200-400-700-120
    const dec10 = summary.byDay.find((d) => d.date === '2026-12-10');
    expect(dec10).toMatchObject({
      salesRevenue: -100,
      customerReturnsHt: 100,
      customerRefunds: 120,
      cashFlow: -120,
    });
    const dec21 = summary.byDay.find((d) => d.date === '2026-12-21');
    expect(dec21).toMatchObject({ customerReturnsTtc: 60, customerRefunds: 0, cashFlow: 0 });
  });
});

describe('returns in backup', () => {
  const sample = () => ({
    schemaVersion: 1,
    organization: { name: 'Alpha' },
    warehouses: [{ id: 'wh-1', name: 'Main warehouse', isDefault: true }],
    products: [
      { id: 'p1', name: 'Laptop', sku: 'LAP-1', unitPrice: '100.00', costPrice: '60.00', taxRate: 20, stock: 10 },
    ],
    stockLevels: [{ id: 'sl-1', productId: 'p1', warehouseId: 'wh-1', quantity: 10 }],
    customers: [{ id: 'cu1', name: 'Sara' }],
    orders: [
      {
        id: 'o1', customerId: 'cu1', customerName: 'Sara', warehouseId: 'wh-1',
        status: 'CONFIRMED', total: '200.00', idempotencyKey: 'key-1',
        items: [
          { id: 'oi1', productId: 'p1', productName: 'Laptop', sku: 'LAP-1', unitPrice: '100.00', costPrice: '60.00', quantity: 2, lineTotal: '200.00' },
        ],
      },
    ],
    invoices: [
      {
        id: 'inv-1', orderId: 'o1', number: 'FAC-2026-0001',
        issuedAt: '2026-12-01T00:00:00Z', dueDate: '2026-12-31T00:00:00Z',
        status: 'ISSUED', subtotalHt: '200.00', totalTva: '40.00', totalTtc: '240.00',
        customerSnapshot: { name: 'Sara' }, orgSnapshot: { name: 'Alpha' }, lines: [],
      },
    ],
    customerReturns: [
      {
        id: 'ret-1', orderId: 'o1', invoiceId: 'inv-1', customerId: 'cu1',
        customerName: 'Sara', warehouseId: 'wh-1', warehouseName: 'Main warehouse',
        number: 'RET-2026-0004', status: 'CONFIRMED', reason: 'Défectueux',
        subtotalHt: '100.00', totalTva: '20.00', totalTtc: '120.00',
        customerSnapshot: { name: 'Sara' }, orgSnapshot: { name: 'Alpha' },
        confirmedAt: '2026-12-10T00:00:00Z',
        items: [
          {
            id: 'ri1', orderItemId: 'oi1', productId: 'p1', productName: 'Laptop',
            sku: 'LAP-1', condition: 'RESELLABLE', quantity: 1,
            unitPrice: '100.00', costPrice: '60.00', taxRate: 20,
            lineHt: '100.00', lineTva: '20.00', lineTtc: '120.00',
            lotAllocations: null,
          },
        ],
      },
    ],
  });

  it('validateBackup accepts reconciled returns, rejects bad totals/over-returns', () => {
    expect(() => validateBackup(sample())).not.toThrow();
    const badTotals = sample();
    badTotals.customerReturns[0].totalTtc = '121.00';
    expect(() => validateBackup(badTotals)).toThrow(/totals do not equal/);
    const over = sample();
    over.customerReturns[0].items[0].quantity = 3;
    over.customerReturns[0].items[0].lineHt = '300.00';
    over.customerReturns[0].items[0].lineTva = '60.00';
    over.customerReturns[0].items[0].lineTtc = '360.00';
    over.customerReturns[0].subtotalHt = '300.00';
    over.customerReturns[0].totalTva = '60.00';
    over.customerReturns[0].totalTtc = '360.00';
    expect(() => validateBackup(over)).toThrow(/sold 2/);
    const badRef = sample();
    badRef.customerReturns[0].invoiceId = 'inv-unknown';
    expect(() => validateBackup(badRef)).toThrow(/unknown invoice/);
  });

  it('import remaps return/order/invoice/product ids and rebuilds the counter', async () => {
    const created: Record<string, Row[]> = {};
    const delegate = (name: string) => ({
      createMany: jest.fn(async ({ data }: Row) => {
        created[name] = data;
        return { count: data.length };
      }),
      create: jest.fn(async ({ data }: Row) => ({ id: `new-${name}`, ...data })),
    });
    const tx: Row = {
      organization: delegate('organization'),
      membership: delegate('membership'),
      warehouse: delegate('warehouse'),
      category: delegate('category'),
      product: delegate('product'),
      stockLevel: delegate('stockLevel'),
      lot: delegate('lot'),
      stockMovement: delegate('stockMovement'),
      customer: delegate('customer'),
      supplier: delegate('supplier'),
      salesOrder: delegate('salesOrder'),
      salesOrderItem: delegate('salesOrderItem'),
      purchaseOrder: delegate('purchaseOrder'),
      purchaseOrderItem: delegate('purchaseOrderItem'),
      invoice: delegate('invoice'),
      invoiceCounter: delegate('invoiceCounter'),
      deliveryNote: delegate('deliveryNote'),
      deliveryNoteCounter: delegate('deliveryNoteCounter'),
      customerReturn: delegate('customerReturn'),
      customerReturnItem: delegate('customerReturnItem'),
      customerReturnCounter: delegate('customerReturnCounter'),
      expense: delegate('expense'),
      purchaseReceipt: delegate('purchaseReceipt'),
      notification: delegate('notification'),
      auditEvent: delegate('auditEvent'),
    };
    tx.organization.create = jest.fn(async ({ data }: Row) => ({
      id: 'org-imported',
      ...data,
    }));
    const prisma: any = {
      organization: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (fn: (t: Row) => unknown) => fn(tx)),
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) =>
          fn(Object.assign({}, prisma, tx)),
      ),
    };
    const service = new BackupService(prisma as never, {
      recordFor: jest.fn().mockResolvedValue(undefined),
    } as never);
    const result = await service.import(
      { userId: 'owner-1', organizationId: 'org-1', role: 'OWNER' },
      sample(),
    );
    expect(result.counts.customerReturns).toBe(1);
    const ret = created.customerReturn[0];
    const order = created.salesOrder[0];
    const invoice = created.invoice[0];
    const product = created.product[0];
    const orderItem = created.salesOrderItem[0];
    expect(ret.id).not.toBe('ret-1');
    expect(ret.orderId).toBe(order.id);
    expect(ret.invoiceId).toBe(invoice.id);
    expect(ret.number).toBe('RET-2026-0004');
    expect(ret.totalTtc).toBe('120.00');
    const item = created.customerReturnItem[0];
    expect(item.returnId).toBe(ret.id);
    expect(item.orderItemId).toBe(orderItem.id);
    expect(item.productId).toBe(product.id);
    // Counter is rebuilt under the imported organization's id
    // (whatever id the import minted for it).
    expect(tx.customerReturnCounter.create).toHaveBeenCalledWith({
      data: { organizationId: ret.organizationId, year: 2026, lastNumber: 4 },
    });
  });

  it('export includes returns with items and no createdById', async () => {
    const empty = jest.fn().mockResolvedValue([]);
    const prisma: Row = {
      organization: {
        findUnique: jest.fn().mockResolvedValue({ id: 'org-1', name: 'Alpha' }),
      },
      category: { findMany: empty },
      warehouse: { findMany: empty },
      product: { findMany: empty },
      stockLevel: { findMany: empty },
      stockMovement: { findMany: empty },
      customer: { findMany: empty },
      salesOrder: { findMany: empty },
      supplier: { findMany: empty },
      purchaseOrder: { findMany: empty },
      invoice: { findMany: empty },
      deliveryNote: { findMany: empty },
      customerReturn: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ret-1', orderId: 'o1', invoiceId: 'inv-1', customerId: 'cu1',
            customerName: 'Sara', warehouseId: 'wh-1', warehouseName: 'Main',
            number: 'RET-2026-0004', status: 'CONFIRMED', reason: null,
            subtotalHt: '100.00', totalTva: '20.00', totalTtc: '120.00',
            customerSnapshot: { name: 'Sara' }, orgSnapshot: { name: 'Alpha' },
            createdById: 'user-secret-id',
            confirmedAt: new Date(), cancelledAt: null,
            createdAt: new Date(), updatedAt: new Date(),
            items: [
              {
                id: 'ri1', orderItemId: 'oi1', productId: 'p1', productName: 'Laptop',
                sku: 'LAP-1', condition: 'RESELLABLE', quantity: 1,
                unitPrice: '100.00', costPrice: '60.00', taxRate: 20,
                lineHt: '100.00', lineTva: '20.00', lineTtc: '120.00',
                lotAllocations: null,
              },
            ],
          },
        ]),
      },
      lot: { findMany: empty },
      expense: { findMany: empty },
      purchaseReceipt: { findMany: empty },
      notification: { findMany: empty },
      auditEvent: { findMany: empty },
    };
    prisma.withOrganization = jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
    );
    const service = new BackupService(prisma as never, {
      recordFor: jest.fn().mockResolvedValue(undefined),
    } as never);
    const backup = await service.export({
      userId: 'owner-1',
      organizationId: 'org-1',
      role: 'OWNER',
    });
    expect(backup.customerReturns).toHaveLength(1);
    expect(backup.customerReturns[0]).toMatchObject({
      number: 'RET-2026-0004',
      totalTtc: '120.00',
    });
    expect(backup.customerReturns[0].items[0].lineHt).toBe('100.00');
    expect(JSON.stringify(backup)).not.toContain('user-secret-id');
  });
});

describe('order cancel vs returns', () => {
  it('blocks cancelling an order with a confirmed return (no double restock)', async () => {
    const tx = {
      salesOrder: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'order-1',
          organizationId: 'org-1',
          status: 'CONFIRMED',
          items: [],
        }),
        updateMany: jest.fn(),
      },
      customerReturn: {
        findFirst: jest.fn().mockResolvedValue({ number: `RET-${YEAR}-0001` }),
      },
    };
    const prisma: any = {
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) =>
          fn(Object.assign({}, prisma, tx)),
      ),
    };
    const service = new OrdersService(prisma as never);
    await expect(service.cancel('org-1', 'order-1')).rejects.toThrow(
      /confirmed customer return/,
    );
    expect(tx.salesOrder.updateMany).not.toHaveBeenCalled();
  });
});
