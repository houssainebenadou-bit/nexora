import 'reflect-metadata';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { CategoriesService } from './categories.service';
import { CustomersService } from '../customers/customers.service';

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


describe('CategoriesService', () => {
  function make() {
    const tx = {
      product: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      category: { delete: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      category: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      withOrganization: withOrganizationFake(() => prisma, tx),
    };
    return { service: new CategoriesService(prisma as never), prisma, tx };
  }

  it('lists tenant categories with active productCount', async () => {
    const { service, prisma } = make();
    prisma.category.findMany.mockResolvedValue([
      {
        id: 'c1',
        organizationId: ORG_ID,
        name: 'Bureau',
        createdAt: new Date(),
        _count: { products: 3 },
      },
    ]);
    const result = await service.list(ORG_ID);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.category.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
    });
    expect(result[0].productCount).toBe(3);
  });

  it('rejects duplicate names per organization with 409', async () => {
    const { service, prisma } = make();
    prisma.category.findFirst.mockResolvedValue({ id: 'c1' });
    await expect(service.create(ORG_ID, { name: 'bureau' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.category.create).not.toHaveBeenCalled();
  });

  it('returns 404 updating/deleting a cross-tenant category', async () => {
    const { service, prisma } = make();
    prisma.category.findFirst.mockResolvedValue(null);
    await expect(
      service.update(OTHER_ORG_ID, 'c1', { name: 'Hijack' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove(OTHER_ORG_ID, 'c1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('deleting a category nulls its products categoryId', async () => {
    const { service, prisma, tx } = make();
    prisma.category.findFirst.mockResolvedValue({ id: 'c1' });
    await expect(service.remove(ORG_ID, 'c1')).resolves.toEqual({
      id: 'c1',
      deleted: true,
    });
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID, categoryId: 'c1' },
      data: { categoryId: null },
    });
    expect(tx.category.delete).toHaveBeenCalledWith({ where: { id: 'c1' } });
  });
});

describe('CustomersService', () => {
  function make() {
    const prisma = {
      customer: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      salesOrder: { groupBy: jest.fn().mockResolvedValue([]) },
      withOrganization: withOrganizationFake(() => prisma),
    };
    return { service: new CustomersService(prisma as never), prisma };
  }

  it('lists active tenant customers with confirmed order stats', async () => {
    const { service, prisma } = make();
    prisma.customer.findMany.mockResolvedValue([
      { id: 'cu1', organizationId: ORG_ID, name: 'Sara', archivedAt: null },
      { id: 'cu2', organizationId: ORG_ID, name: 'Omar', archivedAt: null },
    ]);
    prisma.salesOrder.groupBy.mockResolvedValue([
      { customerId: 'cu1', _count: { _all: 2 }, _sum: { total: '1500.50' } },
    ]);
    const result = await service.list(ORG_ID, 'sa');
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.customer.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG_ID,
      archivedAt: null,
    });
    expect(prisma.salesOrder.groupBy.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG_ID,
      status: 'CONFIRMED',
    });
    expect(result[0]).toMatchObject({ orderCount: 2, totalSpent: 1500.5 });
    expect(result[1]).toMatchObject({ orderCount: 0, totalSpent: 0 });
  });

  it('creates with zero stats and tenant scope', async () => {
    const { service, prisma } = make();
    prisma.customer.create.mockResolvedValue({ id: 'cu1', name: 'Sara' });
    const result = await service.create(ORG_ID, { name: 'Sara Benali' });
    expect(prisma.customer.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG_ID,
      email: null,
    });
    expect(result).toMatchObject({ orderCount: 0, totalSpent: 0 });
  });

  it('returns 404 updating/archiving a cross-tenant customer', async () => {
    const { service, prisma } = make();
    prisma.customer.findFirst.mockResolvedValue(null);
    await expect(
      service.update(OTHER_ORG_ID, 'cu1', { name: 'Hijack' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.archive(OTHER_ORG_ID, 'cu1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.customer.update).not.toHaveBeenCalled();
  });

  it('soft-archives', async () => {
    const { service, prisma } = make();
    prisma.customer.findFirst.mockResolvedValue({ id: 'cu1', archivedAt: null });
    prisma.customer.update.mockResolvedValue({
      id: 'cu1',
      archivedAt: new Date(),
    });
    const result = await service.archive(ORG_ID, 'cu1');
    expect(result.archivedAt).not.toBeNull();
    expect(prisma.customer.update.mock.calls[0][0].data.archivedAt).toBeInstanceOf(Date);
  });
  it('rejects a MEMBER-set discount before opening a transaction', async () => {
    const { service, prisma } = make();
    await expect(
      service.create(
        ORG_ID,
        { name: 'Sara', discountPercent: 10 },
        { userId: 'm1', organizationId: ORG_ID, role: 'MEMBER' } as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.withOrganization).not.toHaveBeenCalled();
    expect(prisma.customer.create).not.toHaveBeenCalled();
  });
});
