import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import { sanitizePdfText } from './invoices.pdf';
import { InvoicesService } from './invoices.service';

const ORG_ID = 'org-1';
const member: AuthContext = { userId: 'member-1', organizationId: ORG_ID, role: 'MEMBER' };
const admin: AuthContext = { userId: 'admin-1', organizationId: ORG_ID, role: 'ADMIN' };
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });
const fakeAlerts = () => ({ scheduleEvaluate: jest.fn() });

const ORDER = {
  id: 'order-1',
  organizationId: ORG_ID,
  customerId: 'cu1',
  customerName: 'Sara Benali',
  status: 'CONFIRMED',
  total: '219.98',
  customer: {
    name: 'Sara Benali',
    email: 'sara@example.com',
    phone: '+212 6 61 00 00 01',
    address: 'Errachidia',
  },
  items: [
    {
      id: 'i1',
      productId: 'p1',
      productName: 'Laptop',
      sku: 'LAP-1',
      unitPrice: '100.00',
      quantity: 2,
      lineTotal: '200.00',
    },
    {
      id: 'i2',
      productId: 'p2',
      productName: 'Livre',
      sku: 'LIV-1',
      unitPrice: '19.99',
      quantity: 1,
      lineTotal: '19.99',
    },
  ],
};

const ORG = {
  id: ORG_ID,
  name: 'Alpha',
  legalName: 'Alpha SARL',
  ice: '001234567000089',
  taxId: '12345678',
  rc: 'RC 42',
  address: 'Errachidia',
  phone: '+212 5 35 00 00 00',
};

function invoiceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    organizationId: ORG_ID,
    orderId: 'order-1',
    number: 'FAC-2026-0007',
    issuedAt: new Date('2026-12-16T10:00:00Z'),
    dueDate: new Date('2027-01-15T10:00:00Z'),
    paidAt: null,
    status: 'ISSUED',
    subtotalHt: '219.99',
    totalTva: '41.40',
    totalTtc: '261.39',
    customerSnapshot: { name: 'Sara Benali', email: null, phone: null, address: null },
    orgSnapshot: { name: 'Alpha', legalName: 'Alpha SARL', ice: '001234567000089', taxId: '12345678', rc: 'RC 42', address: null, phone: null },
    lines: [
      {
        productId: 'p1',
        productName: 'Laptop',
        sku: 'LAP-1',
        quantity: 2,
        unitPrice: '100.00',
        taxRate: 20,
        lineHt: '200.00',
        lineTva: '40.00',
        lineTtc: '240.00',
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function make() {
  const tx = {
    salesOrder: { findFirst: jest.fn().mockResolvedValue(ORDER) },
    invoice: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(async ({ data }: never) => ({
        id: 'inv-new',
        createdAt: new Date(),
        updatedAt: new Date(),
        paidAt: null,
        ...(data as object),
      })),
    },
    organization: { findUnique: jest.fn().mockResolvedValue(ORG) },
    product: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p1', taxRate: 20 },
        { id: 'p2', taxRate: 7 },
      ]),
    },
    invoiceCounter: {
      upsert: jest.fn().mockResolvedValue({ lastNumber: 7 }),
    },
  };
  const prisma: any = {
    // Shared delegate so prisma.* and tx.* assertions both record.
    invoice: tx.invoice,
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) =>
        fn(Object.assign({}, prisma, tx)),
    ),
  };
  const service = new InvoicesService(
    prisma as never,
    fakeAudit() as never,
    fakeAlerts() as never,
  );
  return { service, prisma, tx };
}

describe('InvoicesService.create', () => {
  it('computes HT/TVA/TTC per line with mixed rates and numbers FAC-YYYY-NNNN', async () => {
    const { service, tx } = make();
    const invoice = await service.create(member, { orderId: 'order-1' });
    const year = new Date().getUTCFullYear();
    expect(invoice.number).toBe(`FAC-${year}-0007`);
    // Line 1: 2*100=200 HT, TVA 20% = 40. Line 2: 19.99 HT, TVA 7% = 1.40.
    expect(invoice.subtotalHt).toBe('219.99');
    expect(invoice.totalTva).toBe('41.40');
    expect(invoice.totalTtc).toBe('261.39');
    const lines = invoice.lines as Record<string, unknown>[];
    expect(lines[0]).toMatchObject({ taxRate: 20, lineHt: '200.00', lineTva: '40.00', lineTtc: '240.00' });
    expect(lines[1]).toMatchObject({ taxRate: 7, lineHt: '19.99', lineTva: '1.40', lineTtc: '21.39' });
    // Snapshots frozen at issue time.
    expect(invoice.customerSnapshot).toMatchObject({ name: 'Sara Benali' });
    expect(invoice.orgSnapshot).toMatchObject({
      legalName: 'Alpha SARL',
      ice: '001234567000089',
      taxId: '12345678',
    });
    // Due date defaults to +30 days.
    const issued = new Date(invoice.issuedAt as string).getTime();
    const due = new Date(invoice.dueDate as string).getTime();
    expect(Math.round((due - issued) / 86400000)).toBe(30);
    // Counter incremented inside the transaction.
    expect(tx.invoiceCounter.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { lastNumber: { increment: 1 } },
      }),
    );
  });

  it('rejects a second active invoice with 409, allows replacing a cancelled one', async () => {
    const { service, tx } = make();
    tx.invoice.findFirst.mockResolvedValue({ id: 'inv-1', number: 'FAC-2026-0001' });
    await expect(
      service.create(member, { orderId: 'order-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
    // The active-invoice check excludes CANCELLED rows.
    expect(tx.invoice.findFirst.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      orderId: 'order-1',
      status: { not: 'CANCELLED' },
    });
  });

  it('rejects cancelled orders and cross-tenant order ids', async () => {
    const { service, tx } = make();
    tx.salesOrder.findFirst.mockResolvedValue({ ...ORDER, status: 'CANCELLED' });
    await expect(
      service.create(member, { orderId: 'order-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    tx.salesOrder.findFirst.mockResolvedValue(null);
    await expect(
      service.create(member, { orderId: 'order-other-tenant' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.salesOrder.findFirst.mock.calls[1][0].where).toEqual({
      id: 'order-other-tenant',
      organizationId: ORG_ID,
    });
  });
});

describe('InvoicesService RLS scoping', () => {
  it('creates inside withOrganization with Serializable isolation', async () => {
    const { service, prisma } = make();
    await service.create(member, { orderId: 'order-1' });
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });
});

describe('InvoicesService pay / cancel / pdf', () => {
  it('pay marks PAID with paidAt and is idempotent', async () => {
    const { service, prisma } = make();
    prisma.invoice.findFirst
      .mockResolvedValueOnce(invoiceRow())
      .mockResolvedValueOnce(invoiceRow({ status: 'PAID', paidAt: new Date() }));
    const paid = await service.pay(member, 'inv-1');
    expect(paid.status).toBe('PAID');
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: 'inv-1', organizationId: ORG_ID, status: 'ISSUED' },
      data: { status: 'PAID', paidAt: expect.any(Date) },
    });

    prisma.invoice.findFirst.mockResolvedValue(
      invoiceRow({ status: 'PAID', paidAt: new Date() }),
    );
    await expect(service.pay(member, 'inv-1')).resolves.toMatchObject({
      status: 'PAID',
    });
  });

  it('a paid invoice cannot be cancelled; a cancelled one cannot be paid', async () => {
    const { service, prisma } = make();
    prisma.invoice.findFirst.mockResolvedValue(invoiceRow({ status: 'PAID' }));
    await expect(service.cancel(admin, 'inv-1')).rejects.toThrow(/paid/);

    prisma.invoice.findFirst.mockResolvedValue(invoiceRow({ status: 'CANCELLED' }));
    await expect(service.pay(member, 'inv-1')).rejects.toThrow(/cancelled/);
  });

  it('generates a real PDF buffer with a safe filename', async () => {
    const { service, prisma } = make();
    prisma.invoice.findFirst.mockResolvedValue(invoiceRow());
    const { buffer, filename } = await service.pdf(ORG_ID, 'inv-1', 'fr');
    expect(filename).toBe('invoice-FAC-2026-0007.pdf');
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
    expect(buffer.length).toBeGreaterThan(1000);
  });

  it('pdf for a cross-tenant invoice is 404', async () => {
    const { service, prisma } = make();
    prisma.invoice.findFirst.mockResolvedValue(null);
    await expect(service.pdf('org-2', 'inv-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('sanitizes control characters out of PDF strings', () => {
    expect(sanitizePdfText('Alpha\nSARL\u0000 injected')).toBe(
      'Alpha SARL injected',
    );
    expect(sanitizePdfText(null)).toBe('');
    expect(sanitizePdfText('x'.repeat(300), 10)).toHaveLength(10);
  });
});
