import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AlertsService } from './alerts.service';

const ORG_ID = 'org-1';
const NOW = new Date('2026-12-16T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000);

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

function make(overrides: Record<string, unknown> = {}) {
  const prisma = scoped({
    product: { findMany: jest.fn().mockResolvedValue([]) },
    stockMovement: { groupBy: jest.fn().mockResolvedValue([]) },
    salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    lot: { findMany: jest.fn().mockResolvedValue([]) },
    notification: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    ...overrides,
  });
  return { service: new AlertsService(prisma as never), prisma };
}

const product = (o: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Laptop',
  sku: 'LAP-1',
  stock: 10,
  reorderLevel: 5,
  createdAt: daysAgo(60),
  ...o,
});

describe('AlertsService.evaluate rules', () => {
  it('triggers LOW_STOCK at or below reorder level with language-neutral params', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([
      product({ stock: 5, reorderLevel: 5 }),
      product({ id: 'p2', name: 'Souris', sku: 'MOU-2', stock: 9, reorderLevel: 5 }),
    ]);
    prisma.stockMovement.groupBy.mockResolvedValue([
      { productId: 'p1', _max: { createdAt: daysAgo(1) } },
      { productId: 'p2', _max: { createdAt: daysAgo(1) } },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual(['low-stock:p1']);
    const upsert = prisma.notification.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({
      organizationId_dedupeKey: { organizationId: ORG_ID, dedupeKey: 'low-stock:p1' },
    });
    expect(upsert.create).toMatchObject({
      type: 'LOW_STOCK',
      severity: 'warning',
      entityType: 'product',
      entityId: 'p1',
      params: { name: 'Laptop', sku: 'LAP-1', stock: 5, reorderLevel: 5 },
    });
  });

  it('triggers DORMANT_PRODUCT after 30 days without movement, not for new products', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([
      product({ stock: 8 }),
      product({ id: 'p2', sku: 'NEW-1', stock: 8, createdAt: daysAgo(2) }),
    ]);
    prisma.stockMovement.groupBy.mockResolvedValue([
      { productId: 'p1', _max: { createdAt: daysAgo(45) } },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual(['dormant:p1']);
    expect(prisma.notification.upsert.mock.calls[0][0].create).toMatchObject({
      type: 'DORMANT_PRODUCT',
      severity: 'info',
    });
  });

  it('triggers SALES_DROP only when down >30% and previous week >= 1000 MAD', async () => {
    const { service, prisma } = make();
    prisma.salesOrder.findMany.mockResolvedValue([
      { total: '2000.00', createdAt: daysAgo(10) }, // previous 7d
      { total: '1000.00', createdAt: daysAgo(2) }, // last 7d: -50%
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toHaveLength(1);
    expect(result.triggered[0]).toMatch(/^sales-drop:\d{4}-\d{2}-\d{2}$/);
    expect(prisma.notification.upsert.mock.calls[0][0].create.params).toMatchObject({
      last7Revenue: 1000,
      prev7Revenue: 2000,
      dropPct: 50,
    });

    // Small previous revenue: no alert even at -90%.
    const small = make();
    small.prisma.salesOrder.findMany.mockResolvedValue([
      { total: '500.00', createdAt: daysAgo(10) },
      { total: '50.00', createdAt: daysAgo(2) },
    ]);
    await expect(small.service.evaluate(ORG_ID, NOW)).resolves.toMatchObject({
      triggered: [],
    });
  });

  it('triggers OVERDUE_INVOICE as critical for issued past-due invoices', async () => {
    const { service, prisma } = make();
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 'inv-1',
        number: 'FAC-2026-0003',
        totalTtc: '261.39',
        dueDate: daysAgo(3),
      },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual(['overdue-invoice:inv-1']);
    expect(prisma.notification.upsert.mock.calls[0][0].create).toMatchObject({
      type: 'OVERDUE_INVOICE',
      severity: 'critical',
      params: { number: 'FAC-2026-0003', totalTtc: '261.39' },
    });
    // Query is tenant-scoped and only ISSUED + past due.
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      status: 'ISSUED',
      dueDate: { lt: NOW },
    });
  });
});

describe('AlertsService dedupe / resolve semantics', () => {
  it('re-triggering a still-active alert keeps its read state', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([product({ stock: 1 })]);
    prisma.stockMovement.groupBy.mockResolvedValue([
      { productId: 'p1', _max: { createdAt: daysAgo(1) } },
    ]);
    prisma.notification.findMany.mockResolvedValue([
      {
        id: 'n1',
        dedupeKey: 'low-stock:p1',
        type: 'LOW_STOCK',
        readAt: daysAgo(1),
        resolvedAt: null,
      },
    ]);
    await service.evaluate(ORG_ID, NOW);
    const update = prisma.notification.upsert.mock.calls[0][0].update;
    expect(update.readAt).toBeUndefined();
    expect(update.resolvedAt).toBeUndefined();
  });

  it('re-triggering after resolution clears resolvedAt and readAt', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([product({ stock: 1 })]);
    prisma.stockMovement.groupBy.mockResolvedValue([
      { productId: 'p1', _max: { createdAt: daysAgo(1) } },
    ]);
    prisma.notification.findMany.mockResolvedValue([
      {
        id: 'n1',
        dedupeKey: 'low-stock:p1',
        type: 'LOW_STOCK',
        readAt: daysAgo(5),
        resolvedAt: daysAgo(4),
      },
    ]);
    await service.evaluate(ORG_ID, NOW);
    const update = prisma.notification.upsert.mock.calls[0][0].update;
    expect(update.resolvedAt).toBeNull();
    expect(update.readAt).toBeNull();
  });

  it('resolves alerts whose condition cleared, leaves foreign types alone', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([product({ stock: 50 })]);
    prisma.stockMovement.groupBy.mockResolvedValue([
      { productId: 'p1', _max: { createdAt: daysAgo(1) } },
    ]);
    prisma.notification.findMany.mockResolvedValue([
      { id: 'n1', dedupeKey: 'low-stock:p1', type: 'LOW_STOCK', readAt: null, resolvedAt: null },
      { id: 'n2', dedupeKey: 'custom:x', type: 'CUSTOM', readAt: null, resolvedAt: null },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.resolved).toEqual(['low-stock:p1']);
    expect(prisma.notification.update).toHaveBeenCalledTimes(1);
    expect(prisma.notification.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: { resolvedAt: NOW },
    });
  });

  it('never throws, even when the database is unavailable', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockRejectedValue(new Error('db down'));
    await expect(service.evaluate(ORG_ID, NOW)).resolves.toEqual({
      triggered: [],
      resolved: [],
    });
  });
});

describe('AlertsService list / read', () => {
  it('lists active notifications with unread count, tenant-scoped', async () => {
    const { service, prisma } = make();
    prisma.notification.findMany
      .mockResolvedValueOnce([]) // evaluate: existing
      .mockResolvedValueOnce([
        {
          id: 'n1',
          type: 'LOW_STOCK',
          severity: 'warning',
          entityType: 'product',
          entityId: 'p1',
          dedupeKey: 'low-stock:p1',
          params: { stock: 1 },
          readAt: null,
          resolvedAt: null,
          createdAt: NOW,
        },
      ]);
    prisma.notification.count.mockResolvedValue(1);
    const result = await service.list(ORG_ID, { unreadOnly: true });
    expect(result.unreadCount).toBe(1);
    expect(result.notifications[0]).toMatchObject({ id: 'n1', type: 'LOW_STOCK' });
    // list wraps once; evaluate reuses that tx (no nesting).
    expect(prisma.withOrganization).toHaveBeenCalledTimes(1);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.notification.findMany.mock.calls[1][0].where).toEqual({
      organizationId: ORG_ID,
      resolvedAt: null,
      readAt: null,
    });
  });

  it('markRead is tenant-scoped (404 cross-tenant)', async () => {
    const { service, prisma } = make();
    prisma.notification.findFirst.mockResolvedValue(null);
    await expect(service.markRead('org-2', 'n1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.notification.findFirst).toHaveBeenCalledWith({
      where: { id: 'n1', organizationId: 'org-2' },
    });
  });
});

describe('AlertsService lot expiry rules', () => {
  const lotRow = (o: Record<string, unknown> = {}) => ({
    id: 'lot-1',
    productId: 'p1',
    warehouseId: 'wh-main',
    lotNumber: 'CAF-2026-A',
    expiryDate: new Date(NOW.getTime() + 10 * 86400000),
    quantity: 6,
    product: { name: 'Café', sku: 'CAF-001', archivedAt: null },
    warehouse: { name: 'Main warehouse' },
    ...o,
  });

  it('triggers LOT_EXPIRING_SOON within 30 days with FR/EN-ready params', async () => {
    const { service, prisma } = make();
    prisma.lot.findMany.mockResolvedValue([lotRow()]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual(['lot-expiring:lot-1']);
    expect(prisma.notification.upsert.mock.calls[0][0].create).toMatchObject({
      type: 'LOT_EXPIRING_SOON',
      severity: 'warning',
      entityType: 'lot',
      entityId: 'lot-1',
      params: {
        lotId: 'lot-1',
        productId: 'p1',
        name: 'Café',
        sku: 'CAF-001',
        lotNumber: 'CAF-2026-A',
        quantity: 6,
        warehouseName: 'Main warehouse',
        daysUntilExpiry: 10,
      },
    });
    // Query: tenant-scoped, stocked lots expiring within the window.
    expect(prisma.lot.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG_ID,
      quantity: { gt: 0 },
    });
  });

  it('triggers LOT_EXPIRED as critical and resolves the expiring alert', async () => {
    const { service, prisma } = make();
    prisma.lot.findMany.mockResolvedValue([
      lotRow({ expiryDate: daysAgo(2) }),
    ]);
    prisma.notification.findMany.mockResolvedValue([
      { id: 'n1', dedupeKey: 'lot-expiring:lot-1', type: 'LOT_EXPIRING_SOON', readAt: null, resolvedAt: null },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual(['lot-expired:lot-1']);
    expect(result.resolved).toEqual(['lot-expiring:lot-1']);
    expect(prisma.notification.upsert.mock.calls[0][0].create).toMatchObject({
      type: 'LOT_EXPIRED',
      severity: 'critical',
      params: { daysUntilExpiry: -2 },
    });
  });

  it('resolves lot alerts when the lot is emptied; skips archived products', async () => {
    const { service, prisma } = make();
    prisma.lot.findMany.mockResolvedValue([
      lotRow({ product: { name: 'Café', sku: 'CAF-001', archivedAt: NOW } }),
    ]);
    prisma.notification.findMany.mockResolvedValue([
      { id: 'n1', dedupeKey: 'lot-expiring:lot-1', type: 'LOT_EXPIRING_SOON', readAt: null, resolvedAt: null },
    ]);
    const result = await service.evaluate(ORG_ID, NOW);
    expect(result.triggered).toEqual([]);
    expect(result.resolved).toEqual(['lot-expiring:lot-1']);
  });
});
