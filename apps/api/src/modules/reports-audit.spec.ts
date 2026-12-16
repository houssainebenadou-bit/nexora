import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuditService, sanitizeAuditMetadata } from './audit.service';
import { ReportsService } from './reports.service';

const ORG_ID = 'org-1';

describe('ReportsService.margin', () => {
  function make() {
    const prisma = {
      salesOrder: { findMany: jest.fn() },
    };
    return { service: new ReportsService(prisma as never), prisma };
  }

  const orders = [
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
        {
          productId: 'p2',
          quantity: 1,
          lineTotal: '50.00',
          costPrice: '50.00',
          product: { categoryId: null, category: null },
        },
      ],
    },
    {
      id: 'o2',
      customerId: 'cu2',
      customerName: 'Omar',
      createdAt: new Date('2026-12-12T10:00:00Z'),
      items: [
        {
          productId: 'p1',
          quantity: 1,
          lineTotal: '100.00',
          // Cost snapshot differs from o1: history is preserved.
          costPrice: '80.00',
          product: { categoryId: 'c1', category: { id: 'c1', name: 'Électronique' } },
        },
      ],
    },
  ];

  it('computes totals, byCustomer, byCategory and zero-filled byDay', async () => {
    const { service, prisma } = make();
    prisma.salesOrder.findMany.mockResolvedValue(orders);
    const report = await service.margin(ORG_ID, {
      from: '2026-12-09T00:00:00Z',
      to: '2026-12-13T00:00:00Z',
    });
    // Revenue 350, cost 2*60+50+80=250, margin 100 (28.57%).
    expect(report.totals).toEqual({
      revenue: 350,
      cost: 250,
      margin: 100,
      marginPct: 28.57,
      orders: 2,
    });
    expect(report.byCustomer[0]).toMatchObject({
      customerId: 'cu1',
      customerName: 'Sara',
      revenue: 250,
      cost: 170,
      margin: 80,
      orders: 1,
    });
    expect(report.byCategory).toEqual([
      expect.objectContaining({
        categoryId: 'c1',
        categoryName: 'Électronique',
        revenue: 300,
        cost: 200,
        margin: 100,
        orders: 2,
      }),
      expect.objectContaining({
        categoryId: null,
        categoryName: 'Uncategorized',
        revenue: 50,
        margin: 0,
      }),
    ]);
    expect(report.byDay.map((d) => d.date)).toEqual([
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    expect(report.byDay[1]).toEqual({
      date: '2026-12-10',
      revenue: 250,
      cost: 170,
      margin: 80,
    });
    expect(report.byDay[0]).toMatchObject({ revenue: 0, margin: 0 });
    // Tenant + confirmed + period scoping.
    expect(prisma.salesOrder.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG_ID,
      status: 'CONFIRMED',
    });
  });

  it('supports the days preset and validates the period', async () => {
    const { service, prisma } = make();
    prisma.salesOrder.findMany.mockResolvedValue([]);
    const report = await service.margin(ORG_ID, { days: '7' });
    const span =
      new Date(report.period.to).getTime() -
      new Date(report.period.from).getTime();
    expect(Math.round(span / 86400000)).toBe(7);
    expect(report.totals).toMatchObject({ revenue: 0, marginPct: 0, orders: 0 });

    await expect(
      service.margin(ORG_ID, { from: '2026-12-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.margin(ORG_ID, {
        from: '2026-12-10T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
      }),
    ).rejects.toThrow(/before/);
  });
});

describe('AuditService', () => {
  function make() {
    const prisma = {
      auditEvent: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ fullName: 'Sara Benali' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    return { service: new AuditService(prisma as never), prisma };
  }

  it('records with resolved actor name and sanitized metadata', async () => {
    const { service, prisma } = make();
    await service.record(prisma, {
      orgId: ORG_ID,
      actorId: 'user-1',
      action: 'product.update',
      entity: 'product',
      entityId: 'p1',
      metadata: {
        fields: ['name'],
        password: 'should-not-appear',
        nested: { refreshToken: 'nope', ok: true },
      },
    });
    const data = prisma.auditEvent.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      organizationId: ORG_ID,
      actorId: 'user-1',
      actorName: 'Sara Benali',
      action: 'product.update',
    });
    expect(data.metadata).toEqual({ fields: ['name'], nested: { ok: true } });
  });

  it('is best-effort: failures never throw', async () => {
    const { service, prisma } = make();
    prisma.auditEvent.create.mockRejectedValue(new Error('db down'));
    await expect(
      service.record(prisma, {
        orgId: ORG_ID,
        action: 'x',
        entity: 'y',
      }),
    ).resolves.toBeUndefined();
    // Missing delegate (partial mock / pre-migration) is also fine.
    await expect(
      service.record({}, { orgId: ORG_ID, action: 'x', entity: 'y' }),
    ).resolves.toBeUndefined();
  });

  it('lists with filters, pagination and actor name resolution', async () => {
    const { service, prisma } = make();
    prisma.auditEvent.findMany.mockResolvedValue([
      {
        id: 'e1',
        organizationId: ORG_ID,
        actorId: 'user-1',
        actorName: null,
        action: 'invoice.issue',
        entity: 'invoice',
        entityId: 'inv-1',
        metadata: { number: 'FAC-2026-0001' },
        createdAt: new Date(),
      },
    ]);
    prisma.auditEvent.count.mockResolvedValue(51);
    prisma.user.findMany.mockResolvedValue([
      { id: 'user-1', fullName: 'Sara Benali' },
    ]);
    const result = await service.list(ORG_ID, {
      action: 'invoice.issue',
      page: 2,
      pageSize: 50,
    });
    expect(result.total).toBe(51);
    expect(result.page).toBe(2);
    expect(result.items[0].actorName).toBe('Sara Benali');
    expect(prisma.auditEvent.findMany.mock.calls[0][0]).toMatchObject({
      where: { organizationId: ORG_ID, action: 'invoice.issue' },
      skip: 50,
      take: 50,
      orderBy: { createdAt: 'desc' },
    });
  });

  it('sanitizeAuditMetadata strips sensitive keys recursively', () => {
    expect(
      sanitizeAuditMetadata({
        a: 1,
        apiKey: 'x',
        list: [{ tokenHash: 'y', keep: 2 }],
      }),
    ).toEqual({ a: 1, list: [{ keep: 2 }] });
  });
});
