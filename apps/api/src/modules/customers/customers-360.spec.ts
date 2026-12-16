import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// backup.service imports Prisma.DbNull from the generated client;
// unit tests run without one (see jest.config.js), so stub it.
jest.mock('@prisma/client', () => ({ Prisma: { DbNull: Symbol('DbNull') } }));

import { BackupService, validateBackup } from '../backup/backup.service';
import { AuthContext, hasPermission, PERMISSIONS_KEY } from '../common/common';
import { CustomersController } from './customers.controller';
import {
  CreateCustomerDto,
  UpdateCustomerNotesDto,
} from './customers.dto';
import { CustomersService } from './customers.service';

const ORG_ID = 'org-1';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const member: AuthContext = {
  userId: 'member-1',
  organizationId: ORG_ID,
  role: 'MEMBER',
};
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });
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


const customerRow = {
  id: 'cu1',
  organizationId: ORG_ID,
  name: 'Sara Benali',
  email: 'sara@example.com',
  phone: '+212 6 61 00 00 01',
  address: 'Errachidia',
  notes: 'Préfère la livraison le matin.',
  archivedAt: null,
  createdAt: daysAgo(90),
  updatedAt: daysAgo(1),
};

function order(
  id: string,
  status: string,
  total: string,
  createdAt: Date,
  items: { productId: string; quantity: number; lineTotal: string }[],
) {
  return { id, organizationId: ORG_ID, customerId: 'cu1', status, total, createdAt, items };
}

function invoice(
  id: string,
  orderId: string,
  number: string,
  status: string,
  totalTtc: string,
  issuedAt: Date,
  dueDate: Date,
  paidAt: Date | null = null,
) {
  const ht = (Number(totalTtc) / 1.2).toFixed(2);
  return {
    id,
    organizationId: ORG_ID,
    orderId,
    number,
    status,
    subtotalHt: ht,
    totalTva: (Number(totalTtc) - Number(ht)).toFixed(2),
    totalTtc,
    issuedAt,
    dueDate,
    paidAt,
  };
}

function customerReturn(
  id: string,
  orderId: string,
  number: string,
  status: string,
  totalTtc: string,
  confirmedAt: Date,
  invoiceRow: { id: string; number: string; status: string } | null = null,
) {
  return {
    id,
    organizationId: ORG_ID,
    orderId,
    invoiceId: invoiceRow?.id ?? null,
    invoice: invoiceRow,
    customerId: 'cu1',
    number,
    status,
    reason: 'Retour',
    subtotalHt: totalTtc,
    totalTva: '0.00',
    totalTtc,
    confirmedAt,
    cancelledAt: status === 'CANCELLED' ? confirmedAt : null,
    createdAt: confirmedAt,
  };
}

function make360() {
  const orders = [
    // Newest first, as the query returns them. o3 is CANCELLED and
    // newest: it must not affect stats or first/last order dates.
    order('o3-cancelled', 'CANCELLED', '999.00', daysAgo(1), [
      { productId: 'p1', quantity: 1, lineTotal: '999.00' },
    ]),
    order('o5', 'CONFIRMED', '100.00', daysAgo(3), [
      { productId: 'p1', quantity: 1, lineTotal: '100.00' },
    ]),
    order('o2', 'CONFIRMED', '500.00', daysAgo(20), [
      { productId: 'p2', quantity: 2, lineTotal: '500.00' },
    ]),
    order('o4', 'CONFIRMED', '200.00', daysAgo(30), [
      { productId: 'p1', quantity: 1, lineTotal: '200.00' },
    ]),
    order('o1', 'CONFIRMED', '1000.00', daysAgo(40), [
      { productId: 'p1', quantity: 1, lineTotal: '1000.00' },
    ]),
  ];
  const invoices = [
    invoice('inv3', 'o5', 'FAC-2026-0003', 'ISSUED', '120.00', daysAgo(3), daysAgo(-20)),
    invoice('inv2', 'o4', 'FAC-2026-0002', 'PAID', '240.00', daysAgo(29), daysAgo(0), daysAgo(25)),
    invoice('inv1', 'o1', 'FAC-2026-0001', 'ISSUED', '1200.00', daysAgo(39), daysAgo(10)),
    // Cancelled predecessor of inv1: excluded from stats, credit 0.
    invoice('inv0', 'o1', 'FAC-2026-0000', 'CANCELLED', '1200.00', daysAgo(39), daysAgo(10)),
  ];
  const returns = [
    customerReturn('r4', 'o2', 'RET-2026-0004', 'CONFIRMED', '55.00', daysAgo(2)),
    customerReturn('r3', 'o1', 'RET-2026-0003', 'CANCELLED', '999.00', daysAgo(7), {
      id: 'inv1',
      number: 'FAC-2026-0001',
      status: 'ISSUED',
    }),
    customerReturn('r1', 'o1', 'RET-2026-0001', 'CONFIRMED', '240.00', daysAgo(8), {
      id: 'inv1',
      number: 'FAC-2026-0001',
      status: 'ISSUED',
    }),
    customerReturn('r2', 'o4', 'RET-2026-0002', 'CONFIRMED', '48.00', daysAgo(15), {
      id: 'inv2',
      number: 'FAC-2026-0002',
      status: 'PAID',
    }),
  ];
  const prisma = {
    customer: {
      findFirst: jest.fn().mockResolvedValue(customerRow),
      create: jest.fn(),
      update: jest.fn(),
    },
    salesOrder: {
      findMany: jest.fn().mockResolvedValue(orders),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    invoice: { findMany: jest.fn().mockResolvedValue(invoices) },
    customerReturn: { findMany: jest.fn().mockResolvedValue(returns) },
    product: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p1', taxRate: 20 },
        { id: 'p2', taxRate: 10 },
      ]),
    },
    withOrganization: withOrganizationFake(() => prisma),
  };
  const audit = fakeAudit();
  return {
    service: new CustomersService(prisma as never, audit as never),
    prisma,
    audit,
  };
}

describe('CustomersService.get360', () => {
  it('computes stats with return credits netted from outstanding/overdue', async () => {
    const { service, prisma } = make360();
    const result = await service.get360(ORG_ID, 'cu1');

    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'cu1', organizationId: ORG_ID },
    });
    expect(prisma.salesOrder.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      customerId: 'cu1',
    });
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      order: { customerId: 'cu1' },
    });
    expect(prisma.customerReturn.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      customerId: 'cu1',
    });

    expect(result.customer).toMatchObject({
      id: 'cu1',
      name: 'Sara Benali',
      notes: 'Préfère la livraison le matin.',
      archivedAt: null,
    });
    // Confirmed orders: 1000+500+200+100 HT. TTC: invoiced orders use
    // the invoice TTC (1200/240/120); uninvoiced o2 uses current
    // taxRate 10% (500 -> 550). Cancelled o3 excluded everywhere.
    expect(result.stats).toMatchObject({
      ordersCount: 4,
      totalSpentHt: '1800.00',
      totalSpentTtc: '2110.00',
      averageOrderTtc: '527.50',
      invoicedTtc: '1560.00',
      paidTtc: '240.00',
      // inv1 1200 - 240 confirmed credit (cancelled 999 ignored)
      // + inv3 120. The o2 credit (no invoice) and o4 credit (paid
      // invoice) do not reduce outstanding.
      outstandingTtc: '1080.00',
      overdueTtc: '960.00',
      overdueCount: 1,
      returnsCount: 3,
      returnsCreditTtc: '343.00',
    });
    expect(result.stats.firstOrderAt?.getTime()).toBeCloseTo(
      daysAgo(40).getTime(),
      -4,
    );
    expect(result.stats.lastOrderAt?.getTime()).toBeCloseTo(
      daysAgo(3).getTime(),
      -4,
    );
  });

  it('returns recent orders/invoices/returns with credit fields', async () => {
    const { service } = make360();
    const result = await service.get360(ORG_ID, 'cu1');

    const o1 = result.orders.find((o) => o.id === 'o1')!;
    expect(o1).toMatchObject({
      reference: 'o1',
      status: 'CONFIRMED',
      totalHt: '1000.00',
      totalTtc: '1200.00',
      itemsCount: 1,
      invoiceId: 'inv1',
      invoiceNumber: 'FAC-2026-0001',
      invoiceStatus: 'ISSUED',
      returnsCreditTtc: '240.00',
    });
    const o2 = result.orders.find((o) => o.id === 'o2')!;
    expect(o2).toMatchObject({
      totalTtc: '550.00',
      totalQuantity: 2,
      invoiceId: null,
      invoiceNumber: null,
      returnsCreditTtc: '55.00',
    });
    // Cancelled order stays visible in history.
    expect(result.orders[0]).toMatchObject({
      id: 'o3-cancelled',
      status: 'CANCELLED',
    });

    expect(result.invoices.find((i) => i.id === 'inv1')).toMatchObject({
      creditTtc: '240.00',
      remainingTtc: '960.00',
    });
    expect(result.invoices.find((i) => i.id === 'inv2')).toMatchObject({
      status: 'PAID',
      creditTtc: '48.00',
      remainingTtc: '0.00',
    });
    expect(result.invoices.find((i) => i.id === 'inv3')).toMatchObject({
      creditTtc: '0.00',
      remainingTtc: '120.00',
    });
    expect(result.invoices.find((i) => i.id === 'inv0')).toMatchObject({
      status: 'CANCELLED',
      creditTtc: '0.00',
      remainingTtc: '0.00',
    });

    expect(result.returns.find((r) => r.id === 'r1')).toMatchObject({
      invoiceNumber: 'FAC-2026-0001',
      totalTtc: '240.00',
    });
    expect(result.returns.find((r) => r.id === 'r4')).toMatchObject({
      invoiceId: null,
      invoiceNumber: null,
    });
  });

  it('merges a newest-first timeline including invoice_paid', async () => {
    const { service } = make360();
    const result = await service.get360(ORG_ID, 'cu1');
    const times = result.timeline.map((e) => new Date(e.at).getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(result.timeline[0]).toMatchObject({
      type: 'order',
      id: 'o3-cancelled',
      status: 'CANCELLED',
    });
    expect(result.timeline[1]).toMatchObject({
      type: 'return',
      number: 'RET-2026-0004',
      amountTtc: '55.00',
    });
    const paid = result.timeline.find((e) => e.type === 'invoice_paid')!;
    expect(paid).toMatchObject({
      number: 'FAC-2026-0002',
      amountTtc: '240.00',
      invoiceId: 'inv2',
      orderId: 'o4',
    });
    expect(
      result.timeline.filter((e) => e.type === 'invoice_issued'),
    ).toHaveLength(4);
    expect(result.timeline.length).toBeLessThanOrEqual(100);
  });

  it('returns 404 for a cross-tenant customer', async () => {
    const { service, prisma } = make360();
    prisma.customer.findFirst.mockResolvedValue(null);
    await expect(service.get360('org-2', 'cu1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.salesOrder.findMany).not.toHaveBeenCalled();
  });

  it('floors remaining at zero when credits exceed the invoice', async () => {
    const { service, prisma } = make360();
    prisma.salesOrder.findMany.mockResolvedValue([]);
    prisma.invoice.findMany.mockResolvedValue([
      invoice('invX', 'oX', 'FAC-2026-0009', 'ISSUED', '100.00', daysAgo(40), daysAgo(10)),
    ]);
    prisma.customerReturn.findMany.mockResolvedValue([
      customerReturn('rX', 'oX', 'RET-2026-0009', 'CONFIRMED', '150.00', daysAgo(5)),
    ]);
    const result = await service.get360(ORG_ID, 'cu1');
    expect(result.stats).toMatchObject({
      outstandingTtc: '0.00',
      overdueTtc: '0.00',
      overdueCount: 0,
      returnsCreditTtc: '150.00',
    });
    expect(result.invoices[0]).toMatchObject({
      creditTtc: '150.00',
      remainingTtc: '0.00',
    });
  });

  it('handles a customer with no history', async () => {
    const { service, prisma } = make360();
    prisma.salesOrder.findMany.mockResolvedValue([]);
    prisma.invoice.findMany.mockResolvedValue([]);
    prisma.customerReturn.findMany.mockResolvedValue([]);
    const result = await service.get360(ORG_ID, 'cu1');
    expect(result.stats).toMatchObject({
      ordersCount: 0,
      totalSpentHt: '0.00',
      totalSpentTtc: '0.00',
      averageOrderTtc: '0.00',
      outstandingTtc: '0.00',
      overdueCount: 0,
      firstOrderAt: null,
      lastOrderAt: null,
    });
    expect(result.orders).toEqual([]);
    expect(result.timeline).toEqual([]);
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });
});

describe('customer notes', () => {
  it('updates notes with a length-only audit event', async () => {
    const { service, prisma, audit } = make360();
    prisma.customer.update.mockResolvedValue({
      ...customerRow,
      notes: 'Secret interne',
    });
    const result = await service.updateNotes(
      ORG_ID,
      'cu1',
      { notes: '  Secret interne  ' },
      member,
    );
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'cu1' },
      data: { notes: 'Secret interne' },
    });
    expect(result).toMatchObject({ id: 'cu1', notes: 'Secret interne' });
    expect(audit.recordFor.mock.calls[0].slice(0, 6)).toEqual([
      member,
      ORG_ID,
      'customer.notes_update',
      'customer',
      'cu1',
      { notesLength: 'Secret interne'.length },
    ]);
    // Audit row is written inside the scoped transaction.
    expect(audit.recordFor.mock.calls[0][6]).toBeDefined();
    expect(JSON.stringify(audit.recordFor.mock.calls)).not.toContain(
      'Secret interne',
    );
  });

  it('clears notes on null/empty and 404s cross-tenant', async () => {
    const { service, prisma, audit } = make360();
    prisma.customer.update.mockResolvedValue({ ...customerRow, notes: null });
    await service.updateNotes(ORG_ID, 'cu1', { notes: '   ' }, member);
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({
      notes: null,
    });
    expect(audit.recordFor.mock.calls[0][5]).toEqual({ notesLength: 0 });

    prisma.customer.findFirst.mockResolvedValue(null);
    await expect(
      service.updateNotes('org-2', 'cu1', { notes: 'x' }, member),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.customer.update).toHaveBeenCalledTimes(1);
  });

  it('accepts notes on create/update, normalising empty to null', async () => {
    const { service, prisma } = make360();
    prisma.customer.create.mockResolvedValue({ ...customerRow });
    await service.create(ORG_ID, { name: 'Sara Benali', notes: '  Note  ' });
    expect(prisma.customer.create.mock.calls[0][0].data.notes).toBe('Note');

    prisma.customer.update.mockResolvedValue({ ...customerRow, notes: null });
    await service.update(ORG_ID, 'cu1', { notes: '' });
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({
      notes: null,
    });
  });

  it('is MEMBER+ via customers:notes while profile update stays ADMIN+', () => {
    expect(hasPermission('VIEWER', 'customers:notes')).toBe(false);
    expect(hasPermission('MEMBER', 'customers:notes')).toBe(true);
    expect(hasPermission('ADMIN', 'customers:notes')).toBe(true);
    expect(hasPermission('OWNER', 'customers:notes')).toBe(true);
    expect(hasPermission('MEMBER', 'customers:update')).toBe(false);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        CustomersController.prototype.get360,
      ),
    ).toEqual(['read']);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        CustomersController.prototype.updateNotes,
      ),
    ).toEqual(['customers:notes']);
  });

  it('validates the notes DTO (required, nullable, 5000 cap)', async () => {
    const errorsFor = async (dto: object, cls: never) =>
      validate(plainToInstance(cls, dto));
    expect(
      await errorsFor({ notes: 'ok' }, UpdateCustomerNotesDto as never),
    ).toHaveLength(0);
    expect(
      await errorsFor({ notes: null }, UpdateCustomerNotesDto as never),
    ).toHaveLength(0);
    expect(
      (await errorsFor({}, UpdateCustomerNotesDto as never)).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await errorsFor(
          { notes: 'x'.repeat(5001) },
          UpdateCustomerNotesDto as never,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await errorsFor(
          { name: 'Sara', notes: 'x'.repeat(5001) },
          CreateCustomerDto as never,
        )
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe('backup customer notes', () => {
  const owner: AuthContext = {
    userId: 'owner-1',
    organizationId: ORG_ID,
    role: 'OWNER',
  };

  it('exports notes', async () => {
    const empty = jest.fn().mockResolvedValue([]);
    const prisma = {
      organization: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: ORG_ID, name: 'Alpha', slug: 'alpha' }),
      },
      category: { findMany: empty },
      warehouse: { findMany: empty },
      product: { findMany: empty },
      stockLevel: { findMany: empty },
      stockMovement: { findMany: empty },
      customer: { findMany: jest.fn().mockResolvedValue([customerRow]) },
      salesOrder: { findMany: empty },
      supplier: { findMany: empty },
      purchaseOrder: { findMany: empty },
      invoice: { findMany: empty },
      deliveryNote: { findMany: empty },
      customerReturn: { findMany: empty },
      lot: { findMany: empty },
      expense: { findMany: empty },
      purchaseReceipt: { findMany: empty },
      notification: { findMany: empty },
      auditEvent: { findMany: empty },
      withOrganization: withOrganizationFake(() => prisma),
    };
    const service = new BackupService(prisma as never, fakeAudit() as never);
    const backup = await service.export(owner);
    expect(backup.customers[0]).toMatchObject({
      id: 'cu1',
      notes: 'Préfère la livraison le matin.',
    });
  });

  it('imports notes, tolerates old backups without them, validates type/length', async () => {
    const makeImport = () => {
      const created: Record<string, unknown[]> = {};
      const tx = {
        organization: {
          create: jest.fn(async ({ data }: never) => ({
            id: 'org-imported',
            ...(data as object),
          })),
        },
        membership: { create: jest.fn().mockResolvedValue({}) },
        warehouse: {
          create: jest.fn().mockResolvedValue({ id: 'wh-new' }),
          createMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        customer: {
          createMany: jest.fn(async ({ data }: never) => {
            created.customer = data as unknown[];
            return { count: (data as unknown[]).length };
          }),
        },
      };
      const prisma = {
        organization: { findUnique: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
        withOrganization: withOrganizationFake(() => prisma, tx),
      };
      return {
        service: new BackupService(prisma as never, fakeAudit() as never),
        created,
      };
    };
    const base = {
      schemaVersion: 1,
      organization: { name: 'Alpha' },
    };

    const withNotes = makeImport();
    await withNotes.service.import(owner, {
      ...base,
      customers: [{ id: 'cu1', name: 'Sara', notes: 'Note importée' }],
    });
    expect(
      (withNotes.created.customer as Record<string, unknown>[])[0].notes,
    ).toBe('Note importée');

    // Pre-item-16 backup: no notes field at all.
    const oldBackup = makeImport();
    await oldBackup.service.import(owner, {
      ...base,
      customers: [{ id: 'cu1', name: 'Sara' }],
    });
    expect(
      (oldBackup.created.customer as Record<string, unknown>[])[0].notes,
    ).toBeNull();

    expect(() =>
      validateBackup({
        ...base,
        customers: [{ id: 'cu1', name: 'Sara', notes: 42 }],
      }),
    ).toThrow(/notes/);
    expect(() =>
      validateBackup({
        ...base,
        customers: [{ id: 'cu1', name: 'Sara', notes: 'x'.repeat(5001) }],
      }),
    ).toThrow(/notes/);
  });
});
