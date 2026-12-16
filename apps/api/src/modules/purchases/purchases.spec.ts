import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import { PurchasesService } from './purchases.service';

const ORG_ID = 'org-1';
const member: AuthContext = { userId: 'member-1', organizationId: ORG_ID, role: 'MEMBER' };
const admin: AuthContext = { userId: 'admin-1', organizationId: ORG_ID, role: 'ADMIN' };
const owner: AuthContext = { userId: 'member-1', organizationId: ORG_ID, role: 'OWNER' };
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });
const fakeAlerts = () => ({ scheduleEvaluate: jest.fn() });

const SUPPLIER = { id: 'sup-1', name: 'Atlas Fournitures', archivedAt: null };
const LAPTOP = { id: 'p1', name: 'Laptop', sku: 'LAP-1', archivedAt: null };
const MOUSE = { id: 'p2', name: 'Souris', sku: 'MOU-2', archivedAt: null };

function poRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'po-12345678',
    organizationId: ORG_ID,
    supplierId: 'sup-1',
    supplierName: 'Atlas Fournitures',
    status: 'DRAFT',
    total: '1000.00',
    createdById: 'member-1',
    approvedById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    items: [
      {
        id: 'item-1',
        productId: 'p1',
        productName: 'Laptop',
        sku: 'LAP-1',
        quantity: 10,
        receivedQty: 0,
        unitCost: '100.00',
        lineTotal: '1000.00',
      },
    ],
    ...overrides,
  };
}

function make() {
  const tx = {
    supplier: { findFirst: jest.fn().mockResolvedValue(SUPPLIER) },
    product: {
      findMany: jest.fn().mockResolvedValue([LAPTOP, MOUSE]),
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    purchaseOrder: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findFirstOrThrow: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    purchaseOrderItem: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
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
    stockLevel: { upsert: jest.fn().mockResolvedValue({}) },
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    // Shared delegate so prisma.* and tx.* assertions both record.
    purchaseOrder: tx.purchaseOrder,
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) =>
        fn(Object.assign({}, prisma, tx)),
    ),
  };
  const service = new PurchasesService(
    prisma as never,
    fakeAudit() as never,
    fakeAlerts() as never,
  );
  return { service, prisma, tx };
}

describe('PurchasesService.create / update', () => {
  it('merges duplicate lines, snapshots and totals server-side', async () => {
    const { service, tx } = make();
    tx.purchaseOrder.create.mockImplementation(async ({ data }: never) => ({
      ...poRow(),
      total: (data as { total: string }).total,
      items: (data as { items: { create: object[] } }).items.create.map(
        (item, i) => ({ id: `item-${i}`, ...item }),
      ),
    }));
    const result = await service.create(member, {
      supplierId: 'sup-1',
      items: [
        { productId: 'p1', quantity: 2, unitCost: 100 },
        { productId: 'p1', quantity: 3, unitCost: 100 },
        { productId: 'p2', quantity: 4, unitCost: 19.99 },
      ],
    });
    // 5*100 + 4*19.99 = 579.96
    expect(result.total).toBe('579.96');
    expect(result.status).toBe('DRAFT');
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ quantity: 5, lineTotal: '500.00' });
    expect(tx.purchaseOrder.create.mock.calls[0][0].data.createdById).toBe('member-1');
  });

  it('rejects archived supplier, archived product and cross-tenant ids', async () => {
    const first = make();
    first.tx.supplier.findFirst.mockResolvedValue({ ...SUPPLIER, archivedAt: new Date() });
    await expect(
      first.service.create(member, {
        supplierId: 'sup-1',
        items: [{ productId: 'p1', quantity: 1, unitCost: 1 }],
      }),
    ).rejects.toThrow(/archived supplier/);

    const second = make();
    second.tx.product.findMany.mockResolvedValue([{ ...LAPTOP, archivedAt: new Date() }]);
    await expect(
      second.service.create(member, {
        supplierId: 'sup-1',
        items: [{ productId: 'p1', quantity: 1, unitCost: 1 }],
      }),
    ).rejects.toThrow(/archived/);

    const third = make();
    third.tx.supplier.findFirst.mockResolvedValue(null);
    await expect(
      third.service.create(member, {
        supplierId: 'sup-other-tenant',
        items: [{ productId: 'p1', quantity: 1, unitCost: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('only drafts can be edited', async () => {
    const { service, tx } = make();
    tx.purchaseOrder.findFirst.mockResolvedValue(poRow({ status: 'APPROVED' }));
    await expect(
      service.update(member, 'po-12345678', {
        items: [{ productId: 'p1', quantity: 1, unitCost: 1 }],
      }),
    ).rejects.toThrow(/draft/);
  });
});

describe('PurchasesService RLS scoping', () => {
  it('runs list inside withOrganization for the caller org', async () => {
    const { service, prisma } = make();
    await service.list(ORG_ID, 'DRAFT');
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.purchaseOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG_ID, status: 'DRAFT' },
      }),
    );
  });
});

describe('PurchasesService state machine', () => {
  it('submit moves DRAFT to PENDING_APPROVAL only', async () => {
    const { service, prisma } = make();
    prisma.purchaseOrder.findFirst
      .mockResolvedValueOnce(poRow())
      .mockResolvedValueOnce(poRow({ status: 'PENDING_APPROVAL' }));
    const result = await service.submit(member, 'po-12345678');
    expect(result.status).toBe('PENDING_APPROVAL');
    expect(prisma.purchaseOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'po-12345678', organizationId: ORG_ID, status: 'DRAFT' },
      data: { status: 'PENDING_APPROVAL' },
    });

    prisma.purchaseOrder.findFirst.mockResolvedValue(poRow({ status: 'APPROVED' }));
    await expect(service.submit(member, 'po-12345678')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('approval is four-eyes: creator cannot approve unless OWNER', async () => {
    const { service, prisma } = make();
    prisma.purchaseOrder.findFirst.mockResolvedValue({
      id: 'po-12345678',
      status: 'PENDING_APPROVAL',
      createdById: 'member-1',
    });
    // Creator with ADMIN role (same user id) is refused.
    await expect(
      service.approve({ ...admin, userId: 'member-1' }, 'po-12345678'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // A different admin approves.
    prisma.purchaseOrder.findFirst
      .mockResolvedValueOnce({
        id: 'po-12345678',
        status: 'PENDING_APPROVAL',
        createdById: 'member-1',
      })
      .mockResolvedValueOnce(poRow({ status: 'PENDING_APPROVAL' }))
      .mockResolvedValueOnce(
        poRow({ status: 'APPROVED', approvedById: 'admin-1' }),
      );
    const approved = await service.approve(admin, 'po-12345678');
    expect(approved.status).toBe('APPROVED');
    expect(approved.approvedById).toBe('admin-1');

    // The creator as OWNER may approve their own order.
    prisma.purchaseOrder.findFirst
      .mockResolvedValueOnce({
        id: 'po-12345678',
        status: 'PENDING_APPROVAL',
        createdById: 'member-1',
      })
      .mockResolvedValueOnce(poRow({ status: 'PENDING_APPROVAL' }))
      .mockResolvedValueOnce(poRow({ status: 'APPROVED' }));
    await expect(service.approve(owner, 'po-12345678')).resolves.toMatchObject({
      status: 'APPROVED',
    });
  });

  it('approve requires PENDING_APPROVAL (drafts cannot skip submit)', async () => {
    const { service, prisma } = make();
    prisma.purchaseOrder.findFirst.mockResolvedValue({
      id: 'po-12345678',
      status: 'DRAFT',
      createdById: 'someone-else',
    });
    await expect(service.approve(admin, 'po-12345678')).rejects.toThrow(
      /PENDING_APPROVAL/,
    );
  });

  it('cancel is blocked once anything was received, idempotent when cancelled', async () => {
    const { service, prisma } = make();
    prisma.purchaseOrder.findFirst.mockResolvedValue(
      poRow({
        status: 'PARTIALLY_RECEIVED',
        items: [{ ...poRow().items[0], receivedQty: 2 }],
      }),
    );
    await expect(service.cancel(admin, 'po-12345678')).rejects.toThrow(
      /already received/,
    );

    prisma.purchaseOrder.findFirst.mockResolvedValue(poRow({ status: 'CANCELLED' }));
    await expect(service.cancel(admin, 'po-12345678')).resolves.toMatchObject({
      status: 'CANCELLED',
    });
    expect(prisma.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });
});

describe('PurchasesService.receive', () => {
  it('partial receipt updates level, stock and weighted-average cost', async () => {
    const { service, tx } = make();
    tx.purchaseOrder.findFirst.mockResolvedValue(poRow({ status: 'APPROVED' }));
    // Existing stock 10 @ cost 80, receive 10 @ 100 -> WAC 90.00.
    tx.product.findFirst.mockResolvedValue({
      id: 'p1',
      stock: 10,
      costPrice: '80.00',
    });
    tx.purchaseOrder.findFirstOrThrow.mockResolvedValue(
      poRow({
        status: 'PARTIALLY_RECEIVED',
        items: [{ ...poRow().items[0], receivedQty: 4 }],
      }),
    );
    // Receive 4 of 10: WAC = (10*80 + 4*100) / 14 = 85.71 (rounded).
    const result = await service.receive(member, 'po-12345678', {
      lines: [{ itemId: 'item-1', quantity: 4 }],
    });
    expect(result.status).toBe('PARTIALLY_RECEIVED');
    expect(tx.stockLevel.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { productId_warehouseId: { productId: 'p1', warehouseId: 'wh-main' } },
        update: { quantity: { increment: 4 } },
      }),
    );
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', organizationId: ORG_ID },
      data: { stock: { increment: 4 }, costPrice: '85.71' },
    });
    expect(tx.purchaseOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'item-1' },
      data: { receivedQty: { increment: 4 } },
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: 4,
        reason: 'Purchase receipt PO po-12345',
      },
    });
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({
      where: { id: 'po-12345678' },
      data: { status: 'PARTIALLY_RECEIVED' },
    });
  });

  it('full receipt closes the order as RECEIVED', async () => {
    const { service, tx } = make();
    tx.purchaseOrder.findFirst.mockResolvedValue(
      poRow({
        status: 'PARTIALLY_RECEIVED',
        items: [{ ...poRow().items[0], receivedQty: 6 }],
      }),
    );
    tx.product.findFirst.mockResolvedValue({ id: 'p1', stock: 16, costPrice: '90.00' });
    tx.purchaseOrder.findFirstOrThrow.mockResolvedValue(
      poRow({
        status: 'RECEIVED',
        items: [{ ...poRow().items[0], receivedQty: 10 }],
      }),
    );
    const result = await service.receive(member, 'po-12345678', {
      lines: [{ itemId: 'item-1', quantity: 4 }],
    });
    expect(result.status).toBe('RECEIVED');
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({
      where: { id: 'po-12345678' },
      data: { status: 'RECEIVED' },
    });
  });

  it('rejects over-receipt and receiving a draft', async () => {
    const { service, tx } = make();
    tx.purchaseOrder.findFirst.mockResolvedValue(
      poRow({
        status: 'APPROVED',
        items: [{ ...poRow().items[0], receivedQty: 8 }],
      }),
    );
    await expect(
      service.receive(member, 'po-12345678', {
        lines: [{ itemId: 'item-1', quantity: 3 }],
      }),
    ).rejects.toThrow(/only 2 remaining/);
    expect(tx.stockLevel.upsert).not.toHaveBeenCalled();

    tx.purchaseOrder.findFirst.mockResolvedValue(poRow({ status: 'DRAFT' }));
    await expect(
      service.receive(member, 'po-12345678', {
        lines: [{ itemId: 'item-1', quantity: 1 }],
      }),
    ).rejects.toThrow(/APPROVED/);
  });
});
