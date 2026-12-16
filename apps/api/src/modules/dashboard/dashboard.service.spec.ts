import 'reflect-metadata';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { DashboardService } from './dashboard.service';

const ORG_ID = 'org-1';

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

function product(overrides: Record<string, unknown>) {
  return {
    id: 'p1',
    organizationId: ORG_ID,
    name: 'Produit',
    sku: 'SKU-1',
    unitPrice: '100.00',
    stock: 10,
    reorderLevel: 5,
    categoryId: null,
    category: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('DashboardService.summary', () => {
  it('returns tenant-scoped totals, 14d buckets, categories and recents', async () => {
    const today = new Date();
    const prisma = scoped({
      product: {
        findMany: jest.fn().mockResolvedValue([
          product({
            id: 'p1',
            name: 'Laptop',
            unitPrice: '1000.00',
            stock: 2,
            reorderLevel: 5,
            categoryId: 'c1',
            category: { id: 'c1', name: 'Électronique' },
          }),
          product({ id: 'p2', name: 'Chaise', unitPrice: '50.00', stock: 4, reorderLevel: 2 }),
        ]),
      },
      customer: { count: jest.fn().mockResolvedValue(3) },
      salesOrder: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: { _all: 2 }, _sum: { total: '1500.50' } }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'o1',
            customerId: 'cu1',
            customerName: 'Sara',
            status: 'CONFIRMED',
            total: '1000.00',
            createdAt: today,
            items: [],
          },
        ]),
      },
      stockMovement: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            { quantity: 5, createdAt: today },
            { quantity: -2, createdAt: today },
          ])
          .mockResolvedValueOnce([
            {
              id: 'm1',
              productId: 'p1',
              product: { name: 'Laptop' },
              quantity: -1,
              reason: 'Sales order o1',
              createdAt: today,
            },
          ]),
      },
    });
    const service = new DashboardService(prisma as never);
    const summary = await service.summary(ORG_ID);

    // One org-scoped transaction for the whole summary; alerts
    // evaluation reuses it instead of nesting a second one.
    expect(prisma.withOrganization).toHaveBeenCalledTimes(1);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      archivedAt: null,
    });
    expect(summary.totals).toEqual({
      products: 2,
      lowStock: 1,
      inventoryValue: 2200, // 2*1000 + 4*50
      customers: 3,
      orders: 2,
      revenue: 1500.5,
      warehouses: 0,
      unreadNotifications: 0,
    });
    expect(summary.unreadNotifications).toBe(0);
    expect(summary.overdueInvoices).toEqual({ count: 0, amount: 0 });
    expect(summary.warehouses).toBe(0);
    expect(summary.margin30d).toMatchObject({ margin: 0 });
    expect(summary.movements14d).toHaveLength(14);
    const todayBucket = summary.movements14d[13];
    expect(todayBucket.date).toBe(today.toISOString().slice(0, 10));
    expect(todayBucket).toMatchObject({ in: 5, out: 2 });
    expect(summary.movements14d[0]).toMatchObject({ in: 0, out: 0 });

    expect(summary.byCategory).toEqual([
      { categoryId: 'c1', name: 'Électronique', products: 1, stock: 2, value: 2000 },
      { categoryId: null, name: 'Uncategorized', products: 1, stock: 4, value: 200 },
    ]);
    expect(summary.lowStockProducts.map((p) => p.id)).toEqual(['p1']);
    expect(summary.recentOrders[0]).toMatchObject({ id: 'o1', total: '1000.00' });
    expect(summary.recentMovements[0]).toMatchObject({
      productName: 'Laptop',
      quantity: -1,
    });
  });

  it('margin30d is net of promo discount; totals.revenue (order.total) is not double-subtracted', async () => {
    const today = new Date();
    const prisma = scoped({
      product: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { count: jest.fn().mockResolvedValue(1) },
      salesOrder: {
        // Σ order.total: already HT after the 110 discount.
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: { _all: 1 }, _sum: { total: '990.00' } }),
        findMany: jest.fn(async (args: { select?: unknown }) =>
          args.select
            ? [
                {
                  id: 'o1',
                  discountTotal: '110.00',
                  items: [
                    { quantity: 1, lineTotal: '1000.00', costPrice: '400.00' },
                    { quantity: 1, lineTotal: '100.00', costPrice: '50.00' },
                  ],
                },
              ]
            : [
                {
                  id: 'o1',
                  customerId: 'cu1',
                  customerName: 'Sara',
                  status: 'CONFIRMED',
                  total: '990.00',
                  discountTotal: '110.00',
                  createdAt: today,
                  items: [],
                },
              ],
        ),
      },
      stockMovement: { findMany: jest.fn().mockResolvedValue([]) },
    });
    const service = new DashboardService(prisma as never);
    const summary = await service.summary(ORG_ID);
    // Gross lines 1100 - 110 discount = 990; cost 450; margin 540.
    expect(summary.margin30d).toEqual({
      revenue: 990,
      cost: 450,
      margin: 540,
      marginPct: 54.55,
      orders: 1,
    });
    expect(summary.totals.revenue).toBe(990);
    expect(summary.totals.orders).toBe(1);
  });

  it('handles an empty organization with zero-filled buckets', async () => {
    const prisma = scoped({
      product: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { count: jest.fn().mockResolvedValue(0) },
      salesOrder: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: { _all: 0 }, _sum: { total: null } }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      stockMovement: { findMany: jest.fn().mockResolvedValue([]) },
    });
    const service = new DashboardService(prisma as never);
    const summary = await service.summary(ORG_ID);
    expect(summary.totals).toEqual({
      products: 0,
      lowStock: 0,
      inventoryValue: 0,
      customers: 0,
      orders: 0,
      revenue: 0,
      warehouses: 0,
      unreadNotifications: 0,
    });
    expect(summary.movements14d).toHaveLength(14);
    expect(summary.byCategory).toEqual([]);
  });
});
