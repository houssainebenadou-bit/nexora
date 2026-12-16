import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

// Never load the real PrismaService (it needs a generated client + DB).
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ProductsService } from './products.service';

const ORG_ID = 'org-1';
const OTHER_ORG_ID = 'org-2';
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


function productRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    organizationId: ORG_ID,
    name: 'Laptop Pro',
    sku: 'LAP-001',
    unitPrice: '12000.00',
    costPrice: '9000.00',
    taxRate: 20,
    stock: 10,
    stockLevels: [
      { warehouseId: 'wh-main', quantity: 10, warehouse: { name: 'Main warehouse' } },
    ],
    reorderLevel: 5,
    categoryId: null,
    category: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makePrisma() {
  const defaultWarehouse = {
    id: 'wh-main',
    organizationId: ORG_ID,
    name: 'Main warehouse',
    isDefault: true,
    archivedAt: null,
  };
  const tx = {
    product: {
      create: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    warehouse: {
      findFirst: jest.fn().mockResolvedValue(defaultWarehouse),
      create: jest.fn(),
      update: jest.fn(),
    },
    stockLevel: {
      create: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(),
    },
    stockMovement: { create: jest.fn() },
  };
  const prisma = {
    product: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    category: { findFirst: jest.fn(), create: jest.fn() },
    warehouse: {
      findFirst: jest.fn().mockResolvedValue(defaultWarehouse),
      create: jest.fn(),
      update: jest.fn(),
    },
    stockMovement: { findMany: jest.fn() },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    withOrganization: withOrganizationFake(() => prisma, tx),
  };
  return { prisma, tx };
}

function makeService() {
  const { prisma, tx } = makePrisma();
  const service = new ProductsService(prisma as never);
  return { service, prisma, tx };
}

describe('ProductsService.list', () => {
  it('lists active products of the tenant only, with category', async () => {
    const { service, prisma } = makeService();
    prisma.product.findMany.mockResolvedValue([
      productRow({ categoryId: 'c1', category: { id: 'c1', name: 'Électronique' } }),
    ]);
    const result = await service.list(ORG_ID);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      archivedAt: null,
    });
    expect(prisma.product.findMany.mock.calls[0][0].include.stockLevels).toBeDefined();
    expect(result[0]).toMatchObject({
      unitPrice: '12000.00',
      costPrice: '9000.00',
      taxRate: 20,
      stockLevels: [
        { warehouseId: 'wh-main', warehouseName: 'Main warehouse', quantity: 10 },
      ],
      reorderLevel: 5,
      categoryId: 'c1',
      category: { id: 'c1', name: 'Électronique' },
      archivedAt: null,
    });
  });

  it('includeArchived drops the archived filter (archive view)', async () => {
    const { service, prisma } = makeService();
    prisma.product.findMany.mockResolvedValue([]);
    await service.list(ORG_ID, undefined, undefined, true);
    expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
    });
  });

  it('searches name/sku and filters by category', async () => {
    const { service, prisma } = makeService();
    prisma.product.findMany.mockResolvedValue([]);
    await service.list(ORG_ID, ' lap ', 'c1');
    expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      archivedAt: null,
      categoryId: 'c1',
      OR: [
        { name: { contains: 'lap', mode: 'insensitive' } },
        { sku: { contains: 'lap', mode: 'insensitive' } },
      ],
    });
  });
});

describe('ProductsService.create', () => {
  it('creates the product and records opening stock as a tenant movement', async () => {
    const { service, tx } = makeService();
    tx.product.create.mockResolvedValue(productRow());
    tx.product.findUniqueOrThrow.mockResolvedValue(productRow());
    const result = await service.create(ORG_ID, {
      name: 'Laptop Pro',
      sku: 'LAP-001',
      unitPrice: 12000,
      initialStock: 10,
    });
    expect(result.id).toBe('p1');
    expect(tx.product.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG_ID,
      stock: 10,
      reorderLevel: 5,
      categoryId: null,
    });
    expect(tx.stockLevel.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: 10,
      },
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: 10,
        reason: 'Initial stock',
      },
    });
  });

  it('rejects a category from another tenant with 404', async () => {
    const { service, prisma, tx } = makeService();
    prisma.category.findFirst.mockResolvedValue(null);
    await expect(
      service.create(ORG_ID, {
        name: 'Laptop',
        sku: 'LAP-1',
        unitPrice: 1,
        categoryId: 'category-of-other-org',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.category.findFirst).toHaveBeenCalledWith({
      where: { id: 'category-of-other-org', organizationId: ORG_ID },
      select: { id: true },
    });
    expect(tx.product.create).not.toHaveBeenCalled();
  });

  it('maps a duplicate SKU (P2002) to 409 Conflict', async () => {
    const { service, tx } = makeService();
    tx.product.create.mockRejectedValue({ code: 'P2002' });
    await expect(
      service.create(ORG_ID, { name: 'Laptop', sku: 'LAP-014', unitPrice: 1 }),
    ).rejects.toThrow('A product with SKU "LAP-014" already exists.');
    await expect(
      service.create(ORG_ID, { name: 'Laptop', sku: 'LAP-014', unitPrice: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ProductsService.update / archive / restore', () => {
  it('updates fields and can clear the category with null', async () => {
    const { service, prisma } = makeService();
    prisma.product.findFirst.mockResolvedValue(productRow());
    prisma.product.update.mockResolvedValue(
      productRow({ name: 'Laptop Pro 16', reorderLevel: 2 }),
    );
    const result = await service.update(ORG_ID, 'p1', {
      name: 'Laptop Pro 16',
      reorderLevel: 2,
      categoryId: null,
    });
    expect(prisma.product.update.mock.calls[0][0].data).toEqual({
      name: 'Laptop Pro 16',
      reorderLevel: 2,
      categoryId: null,
    });
    expect(result.name).toBe('Laptop Pro 16');
  });

  it('returns 404 for a product of another tenant', async () => {
    const { service, prisma } = makeService();
    prisma.product.findFirst.mockResolvedValue(null);
    await expect(
      service.update(OTHER_ORG_ID, 'p1', { name: 'Hijack' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.archive(OTHER_ORG_ID, 'p1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.restore(OTHER_ORG_ID, 'p1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('archives (soft) and restores, idempotently', async () => {
    const { service, prisma } = makeService();
    prisma.product.findFirst.mockResolvedValue(productRow());
    prisma.product.update.mockResolvedValue(
      productRow({ archivedAt: new Date() }),
    );
    const archived = await service.archive(ORG_ID, 'p1');
    expect(archived.archivedAt).not.toBeNull();
    expect(prisma.product.update.mock.calls[0][0].data.archivedAt).toBeInstanceOf(Date);

    prisma.product.findFirst.mockResolvedValue(
      productRow({ archivedAt: new Date() }),
    );
    prisma.product.update.mockResolvedValue(productRow());
    const restored = await service.restore(ORG_ID, 'p1');
    expect(restored.archivedAt).toBeNull();
  });
});

describe('ProductsService.moveStock', () => {
  it('rejects a zero quantity before touching the database', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.moveStock(ORG_ID, 'p1', { quantity: 0, reason: 'count' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.withOrganization).not.toHaveBeenCalled();
  });

  it('returns 404 for unknown or cross-tenant products', async () => {
    const { service, tx } = makeService();
    tx.product.findFirst.mockResolvedValue(null);
    await expect(
      service.moveStock(OTHER_ORG_ID, 'p1', { quantity: 1, reason: 'delivery' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.product.findFirst).toHaveBeenCalledWith({
      where: { id: 'p1', organizationId: OTHER_ORG_ID },
      select: { id: true, name: true, sku: true, archivedAt: true, trackLots: true },
    });
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  it('rejects movements on archived products', async () => {
    const { service, tx } = makeService();
    tx.product.findFirst.mockResolvedValue({ id: 'p1', archivedAt: new Date() });
    await expect(
      service.moveStock(ORG_ID, 'p1', { quantity: 5, reason: 'delivery' }),
    ).rejects.toThrow(/archived/);
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  it('applies a negative movement with an atomic stock guard', async () => {
    const { service, tx } = makeService();
    tx.product.findFirst.mockResolvedValue({ id: 'p1', archivedAt: null });
    tx.product.updateMany.mockResolvedValue({ count: 1 });
    tx.product.findUniqueOrThrow.mockResolvedValue(productRow({ stock: 7 }));
    const result = await service.moveStock(ORG_ID, 'p1', {
      quantity: -3,
      reason: 'sale',
    });
    expect(result.stock).toBe(7);
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'p1',
        organizationId: ORG_ID,
        archivedAt: null,
        stock: { gte: 3 },
      },
      data: { stock: { increment: -3 } },
    });
    // Warehouse level is decremented conditionally too (invariant).
    expect(tx.stockLevel.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: { gte: 3 },
      },
      data: { quantity: { decrement: 3 } },
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        quantity: -3,
        reason: 'sale',
      },
    });
  });

  it('rejects insufficient stock when the atomic guard matches nothing', async () => {
    const { service, tx } = makeService();
    tx.product.findFirst.mockResolvedValue({ id: 'p1', archivedAt: null });
    tx.stockLevel.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.moveStock(ORG_ID, 'p1', { quantity: -99, reason: 'sale' }),
    ).rejects.toThrow('Insufficient stock.');
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });
});

describe('ProductsService.movements', () => {
  it('returns tenant-scoped history, newest first', async () => {
    const { service, prisma } = makeService();
    prisma.product.findFirst.mockResolvedValue({ id: 'p1' });
    prisma.stockMovement.findMany.mockResolvedValue([
      {
        id: 'm1',
        organizationId: ORG_ID,
        productId: 'p1',
        warehouseId: 'wh-main',
        warehouse: { name: 'Main warehouse' },
        quantity: 5,
        reason: 'delivery',
        createdAt: new Date(),
      },
    ]);
    const result = await service.movements(ORG_ID, 'p1');
    expect(result[0]).toMatchObject({
      id: 'm1',
      warehouseId: 'wh-main',
      warehouseName: 'Main warehouse',
    });
    expect(prisma.stockMovement.findMany.mock.calls[0][0].where).toEqual({
      productId: 'p1',
      organizationId: ORG_ID,
    });
  });

  it('returns 404 for a cross-tenant product', async () => {
    const { service, prisma } = makeService();
    prisma.product.findFirst.mockResolvedValue(null);
    await expect(service.movements(OTHER_ORG_ID, 'p1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ProductsService.importRows', () => {
  it('imports valid rows, reports duplicates/invalid/existing per row', async () => {
    const { service, prisma, tx } = makeService();
    prisma.product.findMany.mockResolvedValue([{ sku: 'EXIST-1' }]);
    prisma.category.findFirst.mockResolvedValue(null);
    prisma.category.create.mockResolvedValue({ id: 'c-new' });
    tx.product.create.mockImplementation(async ({ data }: never) => ({
      id: `id-${(data as { sku: string }).sku}`,
    }));

    const result = await service.importRows(ORG_ID, [
      { name: 'Clavier', sku: 'KEY-1', unitPrice: 450, initialStock: 5, categoryName: 'Accessoires' },
      { name: 'Clavier bis', sku: 'KEY-1', unitPrice: 450 },
      { name: 'Bad price', sku: 'BAD-1', unitPrice: -10 },
      { name: 'Already there', sku: 'EXIST-1', unitPrice: 10 },
      { name: 'Souris', sku: 'MOU-9', unitPrice: 19.99, reorderLevel: 3 },
      { name: 'Unknown field', sku: 'UNK-1', unitPrice: 10, hacker: true },
    ]);

    expect(result.created).toBe(2);
    expect(result.errors.map((e) => e.row)).toEqual([2, 3, 4, 6]);
    expect(result.errors[0].message).toMatch(/Duplicate SKU "KEY-1" in import file/);
    expect(result.errors[1].message).toMatch(/unitPrice/);
    expect(result.errors[2].message).toMatch(/already exists/);
    expect(result.errors[3].message).toMatch(/Unknown field/);
    // Category created in this tenant and attached to the first row.
    expect(prisma.category.create).toHaveBeenCalledWith({
      data: { organizationId: ORG_ID, name: 'Accessoires' },
      select: { id: true },
    });
    expect(tx.product.create.mock.calls[0][0].data.categoryId).toBe('c-new');
    // Existing-SKU lookup is tenant-scoped.
    expect(prisma.product.findMany.mock.calls[0][0].where.organizationId).toBe(ORG_ID);
    // Import transactions are org-scoped with the long timeout.
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
      { timeout: 55_000, maxWait: 10_000 },
    );
  });

  it('reuses an existing category case-insensitively', async () => {
    const { service, prisma, tx } = makeService();
    prisma.product.findMany.mockResolvedValue([]);
    prisma.category.findFirst.mockResolvedValue({ id: 'c-bureau' });
    tx.product.create.mockResolvedValue({ id: 'p9' });
    const result = await service.importRows(ORG_ID, [
      { name: 'Chaise', sku: 'CHR-9', unitPrice: 900, categoryName: 'bureau' },
    ]);
    expect(result).toEqual({ created: 1, errors: [] });
    expect(prisma.category.create).not.toHaveBeenCalled();
    expect(tx.product.create.mock.calls[0][0].data.categoryId).toBe('c-bureau');
  });
});
