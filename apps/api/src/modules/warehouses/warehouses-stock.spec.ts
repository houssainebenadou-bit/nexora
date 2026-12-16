import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import { StockService } from '../stock/stock.service';
import { WarehousesService } from './warehouses.service';

const ORG_ID = 'org-1';
const OTHER_ORG_ID = 'org-2';
const auth: AuthContext = { userId: 'admin-1', organizationId: ORG_ID, role: 'ADMIN' };
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });
const fakeAlerts = () => ({ scheduleEvaluate: jest.fn() });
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


const MAIN = {
  id: 'wh-main',
  organizationId: ORG_ID,
  name: 'Main warehouse',
  code: null,
  isDefault: true,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const SECOND = { ...MAIN, id: 'wh-2', name: 'Secondary', isDefault: false };

describe('WarehousesService', () => {
  function make() {
    const tx = {
      warehouse: {
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      warehouse: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      stockLevel: {
        groupBy: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    const service = new WarehousesService(
      prisma as never,
      fakeAudit() as never,
    );
    return { service, prisma, tx };
  }

  it('lists warehouses with stockUnits and lazily ensures a default', async () => {
    const { service, prisma } = make();
    prisma.warehouse.findFirst.mockResolvedValue(MAIN);
    prisma.warehouse.findMany.mockResolvedValue([MAIN, SECOND]);
    prisma.stockLevel.groupBy.mockResolvedValue([
      { warehouseId: 'wh-main', _sum: { quantity: 12 } },
      { warehouseId: 'wh-2', _sum: { quantity: 3 } },
    ]);
    const result = await service.list(ORG_ID);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(result[0]).toMatchObject({ id: 'wh-main', isDefault: true, stockUnits: 12 });
    expect(result[1]).toMatchObject({ id: 'wh-2', stockUnits: 3 });
    expect(prisma.warehouse.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      archivedAt: null,
    });
  });

  it('creates the default warehouse for an organization that has none', async () => {
    const { service, prisma } = make();
    prisma.warehouse.findFirst
      .mockResolvedValueOnce(null) // no default
      .mockResolvedValueOnce(null); // no warehouse at all
    prisma.warehouse.create.mockResolvedValue(MAIN);
    prisma.warehouse.findMany.mockResolvedValue([MAIN]);
    const result = await service.list(ORG_ID);
    expect(prisma.warehouse.create).toHaveBeenCalledWith({
      data: { organizationId: ORG_ID, name: 'Main warehouse', isDefault: true },
    });
    expect(result[0].isDefault).toBe(true);
  });

  it('promoting a new default unsets the old one in one transaction', async () => {
    const { service, prisma, tx } = make();
    prisma.warehouse.findFirst.mockResolvedValue(SECOND);
    tx.warehouse.update.mockResolvedValue({ ...SECOND, isDefault: true });
    const result = await service.setDefault(ORG_ID, 'wh-2', auth);
    expect(tx.warehouse.updateMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, isDefault: true },
      data: { isDefault: false },
    });
    expect(result.isDefault).toBe(true);
  });

  it('refuses to archive the default or a stocked warehouse; 404 cross-tenant', async () => {
    const { service, prisma } = make();
    prisma.warehouse.findFirst.mockResolvedValue(MAIN);
    await expect(service.archive(ORG_ID, 'wh-main', auth)).rejects.toThrow(
      /default warehouse/,
    );

    prisma.warehouse.findFirst.mockResolvedValue(SECOND);
    prisma.stockLevel.findFirst.mockResolvedValue({ id: 'level-1' });
    await expect(service.archive(ORG_ID, 'wh-2', auth)).rejects.toThrow(
      /still holds stock/,
    );

    prisma.warehouse.findFirst.mockResolvedValue(null);
    await expect(service.archive(OTHER_ORG_ID, 'wh-2', auth)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.warehouse.update).not.toHaveBeenCalled();
  });
});

describe('StockService transfers and counts', () => {
  function make() {
    const tx = {
      product: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          name: 'Laptop',
          sku: 'LAP-1',
          archivedAt: null,
        }),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      warehouse: {
        findFirst: jest.fn(async ({ where }: never) => {
          const id = (where as { id: string }).id;
          return id === 'wh-main' ? MAIN : id === 'wh-2' ? SECOND : null;
        }),
        create: jest.fn(),
        update: jest.fn(),
      },
      stockLevel: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ quantity: 6 })
          .mockResolvedValueOnce({ quantity: 4 }),
        findMany: jest.fn(),
      },
      stockMovement: {
        create: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const prisma = {
      product: { findMany: jest.fn() },
      warehouse: tx.warehouse,
      stockLevel: { findMany: jest.fn() },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    const service = new StockService(
      prisma as never,
      fakeAudit() as never,
      fakeAlerts() as never,
    );
    return { service, prisma, tx };
  }

  it('transfers atomically with paired movements and no cached-total change', async () => {
    const { service, prisma, tx } = make();
    const result = await service.transfer(
      ORG_ID,
      {
        productId: 'p1',
        fromWarehouseId: 'wh-main',
        toWarehouseId: 'wh-2',
        quantity: 4,
      },
      auth,
    );
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(result).toMatchObject({ fromQuantity: 6, toQuantity: 4, quantity: 4 });
    // Source level conditional decrement, destination upsert increment.
    expect(tx.stockLevel.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: { gte: 4 },
      },
      data: { quantity: { decrement: 4 } },
    });
    expect(tx.stockLevel.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { productId_warehouseId: { productId: 'p1', warehouseId: 'wh-2' } },
        update: { quantity: { increment: 4 } },
      }),
    );
    // Product.stock untouched: the total did not change.
    expect(tx.product.updateMany).not.toHaveBeenCalled();
    const movements = tx.stockMovement.createMany.mock.calls[0][0].data;
    expect(movements).toHaveLength(2);
    expect(movements[0].quantity).toBe(-4);
    expect(movements[1].quantity).toBe(4);
    expect(movements[0].transferGroupId).toBe(movements[1].transferGroupId);
    expect(movements[0].transferGroupId).toBe(result.transferGroupId);
  });

  it('rejects same-warehouse, insufficient source stock and cross-tenant warehouses', async () => {
    const { service, tx } = make();
    await expect(
      service.transfer(
        ORG_ID,
        { productId: 'p1', fromWarehouseId: 'wh-main', toWarehouseId: 'wh-main', quantity: 1 },
        auth,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    tx.stockLevel.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.transfer(
        ORG_ID,
        { productId: 'p1', fromWarehouseId: 'wh-main', toWarehouseId: 'wh-2', quantity: 99 },
        auth,
      ),
    ).rejects.toThrow(/Insufficient stock/);
    expect(tx.stockMovement.createMany).not.toHaveBeenCalled();

    await expect(
      service.transfer(
        OTHER_ORG_ID,
        { productId: 'p1', fromWarehouseId: 'wh-other', toWarehouseId: 'wh-2', quantity: 1 },
        auth,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('previews count variances without writing', async () => {
    const { service, prisma } = make();
    prisma.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Laptop', sku: 'LAP-1', archivedAt: null },
      { id: 'p2', name: 'Souris', sku: 'MOU-2', archivedAt: null },
    ]);
    prisma.stockLevel.findMany.mockResolvedValue([
      { productId: 'p1', quantity: 10 },
      { productId: 'p2', quantity: 3 },
    ]);
    const result = await service.countPreview(ORG_ID, {
      warehouseId: 'wh-main',
      lines: [
        { productId: 'p1', countedQty: 8 },
        { productId: 'p2', countedQty: 5 },
      ],
    });
    expect(result.lines).toEqual([
      expect.objectContaining({ productId: 'p1', currentQty: 10, countedQty: 8, variance: -2 }),
      expect.objectContaining({ productId: 'p2', currentQty: 3, countedQty: 5, variance: 2 }),
    ]);
    expect(result.totalVariance).toBe(0);
  });

  it('applies count deltas to level + cached total with ledger rows', async () => {
    const { service, tx } = make();
    tx.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Laptop', sku: 'LAP-1', archivedAt: null },
    ]);
    tx.stockLevel.findMany.mockResolvedValue([{ productId: 'p1', quantity: 10 }]);
    const result = await service.countApply(
      ORG_ID,
      { warehouseId: 'wh-main', lines: [{ productId: 'p1', countedQty: 7 }] },
      auth,
    );
    expect(result).toMatchObject({ applied: true, totalVariance: -3 });
    expect(tx.stockLevel.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { quantity: { decrement: 3 } } }),
    );
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'p1',
        organizationId: ORG_ID,
        archivedAt: null,
        stock: { gte: 3 },
      },
      data: { stock: { increment: -3 } },
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: -3,
        reason: 'Stock count adjustment',
      },
    });
  });

  it('rejects counting archived products and duplicate lines', async () => {
    const { service, prisma, tx } = make();
    tx.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Laptop', sku: 'LAP-1', archivedAt: new Date() },
    ]);
    tx.stockLevel.findMany.mockResolvedValue([]);
    await expect(
      service.countApply(
        ORG_ID,
        { warehouseId: 'wh-main', lines: [{ productId: 'p1', countedQty: 1 }] },
        auth,
      ),
    ).rejects.toThrow(/archived/);

    await expect(
      service.countPreview(ORG_ID, {
        warehouseId: 'wh-main',
        lines: [
          { productId: 'p1', countedQty: 1 },
          { productId: 'p1', countedQty: 2 },
        ],
      }),
    ).rejects.toThrow(/Duplicate/);
    // Duplicate validation is pure input checking: the countApply
    // above opened one scoped transaction, the rejected preview
    // must not open another.
    expect(prisma.withOrganization).toHaveBeenCalledTimes(1);
  });
});
