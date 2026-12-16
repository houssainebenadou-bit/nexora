import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import { DeliveryNotesService } from './delivery-notes.service';
import { generateDeliveryNotePdf } from './delivery-notes.pdf';

const auth: AuthContext = { userId: 'user-1', organizationId: 'org-1', role: 'MEMBER' };
const YEAR = new Date().getUTCFullYear();

const ORDER = {
  id: 'order-1',
  organizationId: 'org-1',
  customerId: 'cu1',
  customerName: 'Sara Benali',
  warehouseId: 'wh-main',
  status: 'CONFIRMED',
  total: '1059.97',
  items: [
    { id: 'i1', productId: 'p1', productName: 'Laptop Pro', sku: 'LAP-001', unitPrice: '1000.00', quantity: 1, lineTotal: '1000.00' },
    { id: 'i2', productId: 'p2', productName: 'Souris', sku: 'MOU-002', unitPrice: '19.99', quantity: 3, lineTotal: '59.97' },
  ],
  customer: { name: 'Sara Benali', email: 'sara@example.com', phone: '+212600000000', address: 'Rue 1, Errachidia' },
};

function make() {
  const tx = {
    salesOrder: { findFirst: jest.fn().mockResolvedValue(ORDER) },
    deliveryNote: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(async ({ data }: never) => ({
        id: 'dn-1',
        createdAt: new Date(),
        updatedAt: new Date(),
        deliveredAt: null,
        receivedBy: null,
        ...(data as object),
      })),
    },
    deliveryNoteCounter: {
      upsert: jest.fn().mockResolvedValue({ lastNumber: 7 }),
    },
    organization: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'org-1',
        name: 'Demo SARL',
        legalName: 'Demo SARL',
        ice: '001234567000089',
        taxId: '12345678',
        rc: 'RC 1',
        address: 'Zone industrielle',
        phone: '+212500000000',
      }),
    },
    warehouse: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'wh-main',
        organizationId: 'org-1',
        name: 'Main warehouse',
        isDefault: true,
        archivedAt: null,
      }),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  const prisma: any = {
    // Shared delegate so prisma.* and tx.* assertions both record.
    deliveryNote: tx.deliveryNote,
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) =>
        fn(Object.assign({}, prisma, tx)),
    ),
  };
  return { service: new DeliveryNotesService(prisma as never), prisma, tx };
}

const noteRow = (o: Record<string, unknown> = {}) => ({
  id: 'dn-1',
  organizationId: 'org-1',
  orderId: 'order-1',
  number: `BL-${YEAR}-0007`,
  status: 'PREPARED',
  warehouseId: 'wh-main',
  warehouseName: 'Main warehouse',
  customerName: 'Sara Benali',
  recipientName: 'Sara Benali',
  deliveryAddress: 'Rue 1, Errachidia',
  deliveryDate: null,
  deliveredAt: null,
  receivedBy: null,
  items: [{ productId: 'p1', productName: 'Laptop Pro', sku: 'LAP-001', quantity: 1 }],
  customerSnapshot: { name: 'Sara Benali', address: 'Rue 1, Errachidia' },
  orgSnapshot: { name: 'Demo SARL', ice: '001234567000089' },
  createdById: 'user-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

describe('DeliveryNotesService.createForOrder', () => {
  it('numbers BL-YYYY-NNNN from the counter and snapshots items without prices', async () => {
    const { service, tx } = make();
    const { note, created } = await service.createForOrder(auth, 'order-1', {});
    expect(created).toBe(true);
    expect(note.number).toBe(`BL-${YEAR}-0007`);
    expect(note.status).toBe('PREPARED');
    expect(note.warehouseName).toBe('Main warehouse');
    expect(note.recipientName).toBe('Sara Benali');
    expect(note.deliveryAddress).toBe('Rue 1, Errachidia');
    expect(note.items).toEqual([
      { productId: 'p1', productName: 'Laptop Pro', sku: 'LAP-001', quantity: 1 },
      { productId: 'p2', productName: 'Souris', sku: 'MOU-002', quantity: 3 },
    ]);
    // No price anywhere in the snapshot.
    expect(JSON.stringify(note.items)).not.toMatch(/unitPrice|lineTotal|1000/);
    expect(tx.deliveryNoteCounter.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId_year: { organizationId: 'org-1', year: YEAR } },
        update: { lastNumber: { increment: 1 } },
      }),
    );
  });

  it('returns the existing note instead of minting a second number', async () => {
    const { service, tx } = make();
    tx.deliveryNote.findFirst.mockResolvedValue(noteRow());
    const { note, created } = await service.createForOrder(auth, 'order-1', {});
    expect(created).toBe(false);
    expect(note.number).toBe(`BL-${YEAR}-0007`);
    expect(tx.deliveryNoteCounter.upsert).not.toHaveBeenCalled();
    expect(tx.deliveryNote.create).not.toHaveBeenCalled();
  });

  it('rejects cancelled orders and unknown/cross-tenant orders', async () => {
    const cancelled = make();
    cancelled.tx.salesOrder.findFirst.mockResolvedValue({ ...ORDER, status: 'CANCELLED' });
    await expect(
      cancelled.service.createForOrder(auth, 'order-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);

    const missing = make();
    missing.tx.salesOrder.findFirst.mockResolvedValue(null);
    await expect(
      missing.service.createForOrder({ ...auth, organizationId: 'org-2' }, 'order-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(missing.tx.salesOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'order-1', organizationId: 'org-2' },
      }),
    );
  });
});

describe('DeliveryNotesService RLS scoping', () => {
  it('creates inside withOrganization with Serializable isolation', async () => {
    const { service, prisma } = make();
    await service.createForOrder(auth, 'order-1', {});
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      'org-1',
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });
});

describe('DeliveryNotesService deliver / cancel', () => {
  it('marks delivered with deliveredAt + receivedBy, idempotently', async () => {
    const { service, prisma } = make();
    prisma.deliveryNote.findFirst
      .mockResolvedValueOnce(noteRow())
      .mockResolvedValueOnce(
        noteRow({ status: 'DELIVERED', deliveredAt: new Date(), receivedBy: 'Sara' }),
      );
    const delivered = await service.deliver(auth, 'dn-1', { receivedBy: 'Sara' });
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.receivedBy).toBe('Sara');
    expect(prisma.deliveryNote.updateMany).toHaveBeenCalledWith({
      where: { id: 'dn-1', organizationId: 'org-1', status: 'PREPARED' },
      data: {
        status: 'DELIVERED',
        deliveredAt: expect.any(Date),
        receivedBy: 'Sara',
      },
    });

    prisma.deliveryNote.findFirst.mockResolvedValue(
      noteRow({ status: 'DELIVERED', receivedBy: 'Sara' }),
    );
    const again = await service.deliver(auth, 'dn-1', { receivedBy: 'Other' });
    expect(again.receivedBy).toBe('Sara');
  });

  it('cancel is blocked after DELIVERED; deliver is blocked after CANCELLED', async () => {
    const { service, prisma } = make();
    prisma.deliveryNote.findFirst.mockResolvedValue(noteRow({ status: 'DELIVERED' }));
    await expect(service.cancel(auth, 'dn-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.deliveryNote.findFirst.mockResolvedValue(noteRow({ status: 'CANCELLED' }));
    await expect(
      service.deliver(auth, 'dn-1', { receivedBy: 'Sara' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Cancelling twice is a no-op.
    const cancelled = await service.cancel(auth, 'dn-1');
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('get/list/pdf are tenant-scoped (404 cross-tenant)', async () => {
    const { service, prisma } = make();
    prisma.deliveryNote.findFirst.mockResolvedValue(null);
    await expect(service.get('org-2', 'dn-1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.pdf('org-2', 'dn-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.deliveryNote.findFirst).toHaveBeenCalledWith({
      where: { id: 'dn-1', organizationId: 'org-2' },
    });
    await service.list('org-1', 'PREPARED');
    expect(prisma.deliveryNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1', status: 'PREPARED' },
      }),
    );
  });
});

describe('delivery note PDF', () => {
  it('renders a real PDF buffer in fr and en, without prices', async () => {
    for (const locale of ['fr', 'en'] as const) {
      const buffer = await generateDeliveryNotePdf(
        {
          number: `BL-${YEAR}-0007`,
          status: 'PREPARED',
          deliveryDate: new Date(),
          deliveredAt: null,
          recipientName: 'Sara Benali',
          deliveryAddress: 'Rue 1, Errachidia',
          warehouseName: 'Main warehouse',
          receivedBy: null,
          customerSnapshot: { name: 'Sara Benali' },
          orgSnapshot: { name: 'Demo SARL', ice: '001234567000089' },
          items: [
            { productName: 'Laptop Pro', sku: 'LAP-001', quantity: 1 },
            { productName: 'Souris', sku: 'MOU-002', quantity: 3 },
          ],
        },
        locale,
      );
      expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(1000);
    }
  });

  it('service pdf returns a safe filename', async () => {
    const { service, prisma } = make();
    prisma.deliveryNote.findFirst.mockResolvedValue(noteRow());
    const { buffer, filename } = await service.pdf('org-1', 'dn-1', 'en');
    expect(filename).toBe(`delivery-note-BL-${YEAR}-0007.pdf`);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
