import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { OrdersService } from './orders.service';

const ORG_ID = 'org-1';
const OTHER_ORG_ID = 'org-2';

const CUSTOMER = { id: 'cu1', name: 'Sara Benali', archivedAt: null };
const LAPTOP = {
  id: 'p1',
  name: 'Laptop Pro',
  sku: 'LAP-001',
  unitPrice: '1000.00',
  costPrice: '700.00',
  stock: 10,
  archivedAt: null,
};
const MOUSE = {
  id: 'p2',
  name: 'Souris',
  sku: 'MOU-002',
  unitPrice: '19.99',
  costPrice: '10.00',
  stock: 5,
  archivedAt: null,
};

function make() {
  const tx = {
    customer: { findFirst: jest.fn().mockResolvedValue(CUSTOMER) },
    product: {
      findMany: jest.fn().mockResolvedValue([LAPTOP, MOUSE]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    salesOrder: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirstOrThrow: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    warehouse: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'wh-main',
        organizationId: ORG_ID,
        name: 'Main warehouse',
        isDefault: true,
        archivedAt: null,
      }),
      create: jest.fn(),
      update: jest.fn(),
    },
    stockLevel: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma: any = {
    // Shared delegate: pre-wrap reads and in-tx reads hit the same
    // mocks, so assertions record on both prisma.* and tx.*.
    salesOrder: tx.salesOrder,
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) =>
        fn(Object.assign({}, prisma, tx)),
    ),
  };
  return { service: new OrdersService(prisma as never), prisma, tx };
}

describe('OrdersService.create', () => {
  it('merges duplicate lines, snapshots prices, decrements atomically', async () => {
    const { service, tx } = make();
    tx.salesOrder.create.mockImplementation(async ({ data }: never) => ({
      id: 'order-12345678',
      customerId: (data as { customerId: string }).customerId,
      customerName: 'Sara Benali',
      warehouseId: (data as { warehouseId: string }).warehouseId,
      status: 'CONFIRMED',
      total: (data as { total: string }).total,
      createdAt: new Date(),
      items: (data as { items: { create: object[] } }).items.create.map(
        (item, i) => ({ id: `item-${i}`, ...item }),
      ),
    }));

    const { order, replayed } = await service.create(ORG_ID, {
      customerId: 'cu1',
      idempotencyKey: 'key-1',
      items: [
        { productId: 'p1', quantity: 1 },
        { productId: 'p2', quantity: 2 },
        { productId: 'p2', quantity: 1 },
      ],
    });

    expect(replayed).toBe(false);
    // 1000.00 + 3 * 19.99 = 1059.97, computed in integer cents.
    expect(order.total).toBe('1059.97');
    expect(order.items).toHaveLength(2);
    expect(order.warehouseId).toBe('wh-main');
    expect(order.items[0]).toMatchObject({ costPrice: '700.00' });
    expect(order.items[1]).toMatchObject({
      productName: 'Souris',
      sku: 'MOU-002',
      unitPrice: '19.99',
      costPrice: '10.00',
      quantity: 3,
      lineTotal: '59.97',
    });
    // Warehouse level decremented conditionally alongside the total.
    expect(tx.stockLevel.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        productId: 'p2',
        warehouseId: 'wh-main',
        quantity: { gte: 3 },
      },
      data: { quantity: { decrement: 3 } },
    });
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'p2', organizationId: ORG_ID, archivedAt: null, stock: { gte: 3 } },
      data: { stock: { decrement: 3 } },
    });
    expect(tx.stockMovement.createMany.mock.calls[0][0].data).toEqual([
      { organizationId: ORG_ID, productId: 'p1', warehouseId: 'wh-main', quantity: -1, reason: 'Sales order order-12' },
      { organizationId: ORG_ID, productId: 'p2', warehouseId: 'wh-main', quantity: -3, reason: 'Sales order order-12' },
    ]);
  });

  it('fails the whole order when any item is insufficient (no order row)', async () => {
    const { service, tx } = make();
    tx.stockLevel.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await expect(
      service.create(ORG_ID, {
        customerId: 'cu1',
        idempotencyKey: 'key-2',
        items: [
          { productId: 'p1', quantity: 1 },
          { productId: 'p2', quantity: 99 },
        ],
      }),
    ).rejects.toThrow(/Insufficient stock for "Souris"/);
    // Transaction rollback discards the first decrement; no order created.
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
    expect(tx.stockMovement.createMany).not.toHaveBeenCalled();
  });

  it('rejects archived products and archived customers', async () => {
    const { service, tx } = make();
    tx.product.findMany.mockResolvedValue([{ ...LAPTOP, archivedAt: new Date() }]);
    await expect(
      service.create(ORG_ID, {
        customerId: 'cu1',
        idempotencyKey: 'key-3',
        items: [{ productId: 'p1', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const second = make();
    second.tx.customer.findFirst.mockResolvedValue({
      ...CUSTOMER,
      archivedAt: new Date(),
    });
    await expect(
      second.service.create(ORG_ID, {
        customerId: 'cu1',
        idempotencyKey: 'key-4',
        items: [{ productId: 'p1', quantity: 1 }],
      }),
    ).rejects.toThrow(/archived customer/);
  });

  it('returns 404 for cross-tenant customer or product ids', async () => {
    const { service, tx } = make();
    tx.customer.findFirst.mockResolvedValue(null);
    await expect(
      service.create(OTHER_ORG_ID, {
        customerId: 'cu1',
        idempotencyKey: 'key-5',
        items: [{ productId: 'p1', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'cu1', organizationId: OTHER_ORG_ID },
    });

    const second = make();
    second.tx.product.findMany.mockResolvedValue([LAPTOP]); // p2 is another tenant's
    await expect(
      second.service.create(ORG_ID, {
        customerId: 'cu1',
        idempotencyKey: 'key-6',
        items: [{ productId: 'p2', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(second.tx.product.findMany.mock.calls[0][0].where.organizationId).toBe(ORG_ID);
  });

  it('replays the same idempotency key without decrementing again', async () => {
    const { service, prisma, tx } = make();
    prisma.salesOrder.findFirst.mockResolvedValue({
      id: 'order-1',
      customerId: 'cu1',
      customerName: 'Sara Benali',
      warehouseId: 'wh-main',
      status: 'CONFIRMED',
      total: '1000.00',
      createdAt: new Date(),
      items: [{ id: 'i1', productId: 'p1', quantity: 1 }],
    });
    const { order, replayed } = await service.create(ORG_ID, {
      customerId: 'cu1',
      idempotencyKey: 'key-1',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect(replayed).toBe(true);
    expect(order.id).toBe('order-1');
    // The replay lookup is a tenant read, so it runs inside the
    // org-scoped transaction (RLS GUC) — but it must not mutate:
    // no order row, no stock decrement.
    expect(prisma.withOrganization).toHaveBeenCalledTimes(1);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  it('returns the winner when a concurrent create hits the unique key', async () => {
    const { service, prisma, tx } = make();
    prisma.salesOrder.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'order-winner',
        customerId: 'cu1',
        customerName: 'Sara Benali',
        status: 'CONFIRMED',
        total: '1000.00',
        createdAt: new Date(),
        items: [{ id: 'i1', productId: 'p1', quantity: 1 }],
      });
    tx.salesOrder.create.mockRejectedValue({ code: 'P2002' });
    const { order, replayed } = await service.create(ORG_ID, {
      customerId: 'cu1',
      idempotencyKey: 'key-race',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect(replayed).toBe(true);
    expect(order.id).toBe('order-winner');
  });
});

describe('OrdersService RLS scoping', () => {
  it('runs list inside withOrganization for the caller org', async () => {
    const { service, prisma } = make();
    await service.list(ORG_ID, 'CONFIRMED');
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.salesOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG_ID, status: 'CONFIRMED' },
      }),
    );
  });
});

describe('OrdersService.cancel', () => {
  const confirmedOrder = {
    id: 'order-12345678',
    customerId: 'cu1',
    customerName: 'Sara Benali',
    status: 'CONFIRMED',
    total: '1059.97',
    createdAt: new Date(),
    items: [
      { id: 'i1', productId: 'p1', productName: 'Laptop Pro', sku: 'LAP-001', unitPrice: '1000.00', quantity: 1, lineTotal: '1000.00' },
      { id: 'i2', productId: 'p2', productName: 'Souris', sku: 'MOU-002', unitPrice: '19.99', quantity: 3, lineTotal: '59.97' },
    ],
  };

  it('restores stock with movement rows and marks CANCELLED', async () => {
    const { service, tx } = make();
    tx.salesOrder.findFirst.mockResolvedValue(confirmedOrder);
    tx.salesOrder.findFirstOrThrow.mockResolvedValue({
      ...confirmedOrder,
      status: 'CANCELLED',
    });
    const order = await service.cancel(ORG_ID, 'order-12345678');
    expect(order.status).toBe('CANCELLED');
    expect(tx.salesOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-12345678', organizationId: ORG_ID, status: 'CONFIRMED' },
      data: { status: 'CANCELLED' },
    });
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'p2', organizationId: ORG_ID },
      data: { stock: { increment: 3 } },
    });
    expect(tx.stockMovement.createMany.mock.calls[0][0].data[0]).toMatchObject({
      quantity: 1,
      warehouseId: 'wh-main',
      reason: 'Cancelled order order-12',
    });
    // Level restored in the fulfilment (here: default) warehouse.
    expect(tx.stockLevel.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { productId_warehouseId: { productId: 'p1', warehouseId: 'wh-main' } },
      }),
    );
  });

  it('cancelling twice is a no-op returning the order unchanged', async () => {
    const { service, tx } = make();
    tx.salesOrder.findFirst.mockResolvedValue({
      ...confirmedOrder,
      status: 'CANCELLED',
    });
    const order = await service.cancel(ORG_ID, 'order-12345678');
    expect(order.status).toBe('CANCELLED');
    expect(tx.salesOrder.updateMany).not.toHaveBeenCalled();
    expect(tx.product.updateMany).not.toHaveBeenCalled();
    expect(tx.stockMovement.createMany).not.toHaveBeenCalled();
  });

  it('returns 404 for a cross-tenant order', async () => {
    const { service, tx } = make();
    tx.salesOrder.findFirst.mockResolvedValue(null);
    await expect(service.cancel(OTHER_ORG_ID, 'order-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.salesOrder.findFirst).toHaveBeenCalledWith({
      where: { id: 'order-1', organizationId: OTHER_ORG_ID },
      include: { items: true },
    });
  });
});
