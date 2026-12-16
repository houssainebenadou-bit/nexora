import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext, hasPermission } from '../common/common';
import { ExpensesService, parsePeriodEnd } from './expenses.service';

const member: AuthContext = { userId: 'user-1', organizationId: 'org-1', role: 'MEMBER' };

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

const expenseRow = (o: Record<string, unknown> = {}) => ({
  id: 'exp-1',
  organizationId: 'org-1',
  category: 'RENT',
  label: 'Loyer',
  amount: '8500.00',
  date: new Date('2026-12-10T00:00:00Z'),
  paymentMethod: 'BANK',
  supplierId: null,
  supplier: null,
  note: null,
  createdById: 'user-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

function make() {
  const prisma = scoped({
    expense: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(async ({ data }: never) => expenseRow(data as Record<string, unknown>)),
      update: jest.fn(async ({ data }: never) => expenseRow(data as Record<string, unknown>)),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: 'sup-1' }) },
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    purchaseReceipt: { findMany: jest.fn().mockResolvedValue([]) },
  });
  return { service: new ExpensesService(prisma as never), prisma };
}

describe('expense permissions (matrix)', () => {
  it('MEMBER+ create, ADMIN+ manage, VIEWER read-only', () => {
    expect(hasPermission('VIEWER', 'expenses:create')).toBe(false);
    expect(hasPermission('VIEWER', 'expenses:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'read')).toBe(true);
    expect(hasPermission('MEMBER', 'expenses:create')).toBe(true);
    expect(hasPermission('MEMBER', 'expenses:manage')).toBe(false);
    expect(hasPermission('ADMIN', 'expenses:manage')).toBe(true);
    expect(hasPermission('OWNER', 'expenses:manage')).toBe(true);
    expect(hasPermission('MEMBER', 'delivery-notes:create')).toBe(true);
    expect(hasPermission('MEMBER', 'delivery-notes:cancel')).toBe(false);
    expect(hasPermission('ADMIN', 'delivery-notes:cancel')).toBe(true);
    expect(hasPermission('VIEWER', 'delivery-notes:create')).toBe(false);
  });
});

describe('ExpensesService CRUD', () => {
  it('creates with tenant supplier check and money serialisation', async () => {
    const { service, prisma } = make();
    const created = await service.create(member, {
      category: 'TRANSPORT',
      label: 'Carburant',
      amount: 860.5,
      date: '2026-12-14',
      paymentMethod: 'CASH',
      supplierId: 'sup-1',
    });
    expect(created.amount).toBe('860.50');
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      'org-1',
      expect.any(Function),
    );
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 'sup-1', organizationId: 'org-1' },
      select: { id: true },
    });
    expect((prisma.expense.create.mock.calls[0][0] as { data: object }).data).toMatchObject({
      organizationId: 'org-1',
      createdById: 'user-1',
      amount: '860.50',
    });
  });

  it('rejects a cross-tenant supplier (404)', async () => {
    const { service, prisma } = make();
    prisma.supplier.findFirst.mockResolvedValue(null);
    await expect(
      service.create(member, {
        category: 'OTHER',
        label: 'Divers',
        amount: 10,
        date: '2026-12-14',
        supplierId: 'sup-other-org',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.expense.create).not.toHaveBeenCalled();
  });

  it('list filters by period/category and paginates, tenant-scoped', async () => {
    const { service, prisma } = make();
    prisma.expense.findMany.mockResolvedValue([expenseRow()]);
    prisma.expense.count.mockResolvedValue(1);
    const result = await service.list('org-1', {
      from: '2026-12-01',
      to: '2026-12-31',
      category: 'RENT',
      page: 2,
      pageSize: 10,
    });
    expect(result).toMatchObject({ total: 1, page: 2, pageSize: 10 });
    expect(result.items[0].amount).toBe('8500.00');
    const args = prisma.expense.findMany.mock.calls[0][0];
    expect(args.where.organizationId).toBe('org-1');
    expect(args.where.category).toBe('RENT');
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  it('update/delete are tenant-scoped (404 cross-tenant)', async () => {
    const { service, prisma } = make();
    prisma.expense.findFirst.mockResolvedValue(null);
    await expect(
      service.update({ ...member, organizationId: 'org-2' }, 'exp-1', { label: 'Xy' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.remove({ ...member, organizationId: 'org-2' }, 'exp-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.expense.deleteMany).not.toHaveBeenCalled();
  });

  it('update can clear supplier/note with null; delete returns the row', async () => {
    const { service, prisma } = make();
    prisma.expense.findFirst.mockResolvedValue(
      expenseRow({ supplierId: 'sup-1', note: 'old' }),
    );
    await service.update(member, 'exp-1', { supplierId: null, note: null });
    expect((prisma.expense.update.mock.calls[0][0] as { data: object }).data).toEqual({
      supplierId: null,
      note: null,
    });
    const removed = await service.remove(member, 'exp-1');
    expect(removed.deleted).toBe(true);
    expect(prisma.expense.deleteMany).toHaveBeenCalledWith({
      where: { id: 'exp-1', organizationId: 'org-1' },
    });
  });
});

describe('treasury summary', () => {
  const FROM = '2026-12-01T00:00:00.000Z';
  const TO = '2026-12-31T23:59:59.999Z';

  function makeTreasury() {
    const { service, prisma } = make();
    prisma.invoice.findMany.mockResolvedValue([
      // Issued + paid in period.
      { status: 'PAID', issuedAt: new Date('2026-12-05T10:00:00Z'), paidAt: new Date('2026-12-10T10:00:00Z'), subtotalHt: '1000.00', totalTtc: '1200.00' },
      // Issued in period, unpaid -> invoiced + receivable.
      { status: 'ISSUED', issuedAt: new Date('2026-12-20T10:00:00Z'), paidAt: null, subtotalHt: '500.00', totalTtc: '600.00' },
      // Issued before period, paid in period -> paid only.
      { status: 'PAID', issuedAt: new Date('2026-11-15T10:00:00Z'), paidAt: new Date('2026-12-02T10:00:00Z'), subtotalHt: '2000.00', totalTtc: '2400.00' },
      // Issued before period, still unpaid -> receivable balance only.
      { status: 'ISSUED', issuedAt: new Date('2026-11-01T10:00:00Z'), paidAt: null, subtotalHt: '300.00', totalTtc: '360.00' },
    ]);
    prisma.salesOrder.findMany.mockResolvedValue([
      {
        createdAt: new Date('2026-12-05T09:00:00Z'),
        items: [
          { quantity: 2, costPrice: '300.00', lineTotal: '1000.00' },
          { quantity: 1, costPrice: '50.00', lineTotal: '100.00' },
        ],
      },
    ]);
    prisma.expense.findMany.mockResolvedValue([
      { category: 'RENT', amount: '400.00', date: new Date('2026-12-03T00:00:00Z') },
      { category: 'TRANSPORT', amount: '60.00', date: new Date('2026-12-10T00:00:00Z') },
      { category: 'RENT', amount: '100.00', date: new Date('2026-12-10T00:00:00Z') },
    ]);
    prisma.purchaseReceipt.findMany.mockResolvedValue([
      { total: '700.00', createdAt: new Date('2026-12-08T00:00:00Z') },
    ]);
    return { service, prisma };
  }

  it('computes invoiced/paid/receivables/cogs/margin/net/cash exactly', async () => {
    const { service } = makeTreasury();
    const summary = await service.treasurySummary('org-1', { from: FROM, to: TO });
    expect(summary.invoicedRevenue).toBe(1500); // 1000 + 500 HT
    expect(summary.paidRevenue).toBe(3600); // 1200 + 2400 TTC
    expect(summary.unpaidReceivables).toBe(960); // 600 + 360
    expect(summary.salesRevenue).toBe(1100);
    expect(summary.cogs).toBe(650); // 2*300 + 50
    expect(summary.grossMargin).toBe(450);
    expect(summary.expensesTotal).toBe(560);
    expect(summary.expensesByCategory).toContainEqual({ category: 'RENT', amount: 500 });
    expect(summary.expensesByCategory).toContainEqual({ category: 'TRANSPORT', amount: 60 });
    expect(summary.expensesByCategory).toContainEqual({ category: 'SALARIES', amount: 0 });
    expect(summary.netProfit).toBe(-110); // 450 - 560
    expect(summary.purchaseReceiptsValue).toBe(700);
    expect(summary.cashPositionEstimate).toBe(2340); // 3600 - 560 - 700
  });

  it('salesRevenue/grossMargin/netProfit are net of promo discount', async () => {
    const { service, prisma } = makeTreasury();
    // Same order as makeTreasury (gross lines 1100, cogs 650) with a
    // 110 HT discount: order.total would be 990.
    prisma.salesOrder.findMany.mockResolvedValue([
      {
        createdAt: new Date('2026-12-05T09:00:00Z'),
        total: '990.00',
        discountTotal: '110.00',
        items: [
          { quantity: 2, costPrice: '300.00', lineTotal: '1000.00' },
          { quantity: 1, costPrice: '50.00', lineTotal: '100.00' },
        ],
      },
    ]);
    const summary = await service.treasurySummary('org-1', { from: FROM, to: TO });
    expect(summary.salesRevenue).toBe(990);
    expect(summary.cogs).toBe(650);
    expect(summary.grossMargin).toBe(340);
    expect(summary.netProfit).toBe(-220); // 340 - 560 expenses
    const dec5 = summary.byDay.find((d) => d.date === '2026-12-05');
    expect(dec5).toMatchObject({ salesRevenue: 990, cogs: 650, grossMargin: 340 });
  });

  it('byDay is zero-filled across the period with daily cash flow', async () => {
    const { service } = makeTreasury();
    const summary = await service.treasurySummary('org-1', { from: FROM, to: TO });
    expect(summary.byDay).toHaveLength(31);
    const dec10 = summary.byDay.find((d) => d.date === '2026-12-10');
    expect(dec10).toMatchObject({
      paidRevenue: 1200,
      expenses: 160,
      cashFlow: 1040,
    });
    const dec1 = summary.byDay.find((d) => d.date === '2026-12-01');
    expect(dec1).toMatchObject({ invoicedRevenue: 0, paidRevenue: 0, expenses: 0, cashFlow: 0 });
    const dec5 = summary.byDay.find((d) => d.date === '2026-12-05');
    expect(dec5).toMatchObject({ invoicedRevenue: 1000, salesRevenue: 1100, cogs: 650, grossMargin: 450 });
  });

  it('period boundaries are inclusive and queries tenant-scoped', async () => {
    const { service, prisma } = makeTreasury();
    await service.treasurySummary('org-1', { from: FROM, to: TO });
    expect(prisma.expense.findMany.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      date: { gte: new Date(FROM), lte: new Date(TO) },
    });
    expect(prisma.salesOrder.findMany.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      status: 'CONFIRMED',
      createdAt: { gte: new Date(FROM), lte: new Date(TO) },
    });
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      status: { not: 'CANCELLED' },
      issuedAt: { lte: new Date(TO) },
    });
  });

  it('category rows carry `amount` summing to expensesTotal (web contract)', async () => {
    // Regression: the web parser once read `total` instead of `amount`,
    // zeroing every category and showing the empty state despite a
    // non-zero expensesTotal. Lock the field name and the invariant.
    const { service } = makeTreasury();
    const summary = await service.treasurySummary('org-1', { from: FROM, to: TO });
    for (const row of summary.expensesByCategory) {
      expect(row).toHaveProperty('amount');
      expect(row).not.toHaveProperty('total');
    }
    const categorySum = summary.expensesByCategory.reduce(
      (sum, row) => sum + row.amount,
      0,
    );
    expect(categorySum).toBe(summary.expensesTotal);
    expect(summary.expensesTotal).toBeGreaterThan(0);
    // byDay revenue series is `paidRevenue`, expenses is `expenses`.
    const dec10 = summary.byDay.find((d) => d.date === '2026-12-10');
    expect(dec10).toHaveProperty('paidRevenue', 1200);
    expect(dec10).toHaveProperty('expenses', 160);
  });

  it('date-only `to` means end of that day (list + treasury)', async () => {
    expect(parsePeriodEnd('2026-12-14').toISOString()).toBe(
      '2026-12-14T23:59:59.999Z',
    );
    expect(parsePeriodEnd('2026-12-14T10:00:00.000Z').toISOString()).toBe(
      '2026-12-14T10:00:00.000Z',
    );
    const { service, prisma } = makeTreasury();
    await service.list('org-1', { from: '2026-12-14', to: '2026-12-14' });
    expect(prisma.expense.findMany.mock.calls[0][0].where.date).toEqual({
      gte: new Date('2026-12-14T00:00:00.000Z'),
      lte: new Date('2026-12-14T23:59:59.999Z'),
    });
    await service.treasurySummary('org-1', {
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(summaryPeriodEnd(prisma)).toEqual(
      new Date('2026-12-31T23:59:59.999Z'),
    );
    function summaryPeriodEnd(p: typeof prisma) {
      const calls = p.expense.findMany.mock.calls;
      return calls[calls.length - 1][0].where.date.lte;
    }
  });

  it('days presets and invalid periods', async () => {
    const { service } = makeTreasury();
    const summary = await service.treasurySummary('org-1', { days: '30' });
    const span =
      new Date(summary.period.to).getTime() - new Date(summary.period.from).getTime();
    expect(Math.round(span / 86_400_000)).toBe(30);
    await expect(
      service.treasurySummary('org-1', { from: TO, to: FROM }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.treasurySummary('org-1', { from: FROM }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
