import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NotFoundException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import {
  MembersService,
  OrganizationService,
} from '../members/members.service';
import { UpdateOrganizationSettingsDto } from '../members/members.dto';
import { CreateProductDto, validateImportRow } from '../products/products.dto';
import { CreateSupplierDto } from './suppliers.dto';
import { SuppliersService } from './suppliers.service';

const ORG_ID = 'org-1';
const auth: AuthContext = { userId: 'admin-1', organizationId: ORG_ID, role: 'ADMIN' };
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


async function errorsFor<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance);
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('SuppliersService', () => {
  function make() {
    const prisma = {
      supplier: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      purchaseOrder: { groupBy: jest.fn().mockResolvedValue([]) },
      withOrganization: withOrganizationFake(() => prisma),
    };
    return {
      service: new SuppliersService(prisma as never, fakeAudit() as never),
      prisma,
    };
  }

  it('creates, lists with purchase stats, archives and restores', async () => {
    const { service, prisma } = make();
    const row = {
      id: 'sup-1',
      organizationId: ORG_ID,
      name: 'Atlas',
      email: null,
      phone: null,
      address: null,
      ice: '002345678000091',
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.supplier.create.mockResolvedValue(row);
    const created = await service.create(
      ORG_ID,
      { name: 'Atlas', ice: '002345678000091' },
      auth,
    );
    expect(created).toMatchObject({ id: 'sup-1', purchaseOrderCount: 0 });
    expect(prisma.supplier.create.mock.calls[0][0].data.organizationId).toBe(ORG_ID);

    prisma.supplier.findMany.mockResolvedValue([row]);
    prisma.purchaseOrder.groupBy.mockResolvedValue([
      { supplierId: 'sup-1', _count: { _all: 2 }, _sum: { total: '9000.00' } },
    ]);
    const listed = await service.list(ORG_ID);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(listed[0]).toMatchObject({ purchaseOrderCount: 2, totalPurchased: 9000 });

    prisma.supplier.findFirst.mockResolvedValue(row);
    prisma.supplier.update.mockResolvedValue({ ...row, archivedAt: new Date() });
    const archived = await service.archive(ORG_ID, 'sup-1', auth);
    expect(archived.archivedAt).not.toBeNull();
  });

  it('404s cross-tenant suppliers', async () => {
    const { service, prisma } = make();
    prisma.supplier.findFirst.mockResolvedValue(null);
    await expect(
      service.update('org-2', 'sup-1', { name: 'Hijack' }, auth),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.supplier.update).not.toHaveBeenCalled();
  });
});

describe('Organization settings', () => {
  it('updates the legal profile tenant-scoped and audits it', async () => {
    const audit = fakeAudit();
    const prisma = {
      organization: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({
          id: ORG_ID,
          name: 'Alpha',
          slug: 'alpha',
          legalName: 'Alpha SARL',
          ice: '001234567000089',
        }),
      },
      withOrganization: withOrganizationFake(() => prisma),
    };
    const service = new OrganizationService(prisma as never, audit as never);
    const result = await service.updateSettings(auth, {
      legalName: 'Alpha SARL',
      ice: '001234567000089',
      rc: null,
    });
    expect(result.legalName).toBe('Alpha SARL');
    expect(prisma.organization.update.mock.calls[0][0]).toMatchObject({
      where: { id: ORG_ID },
      data: { legalName: 'Alpha SARL', ice: '001234567000089', rc: null },
    });
    // First six args as before; a 7th (the scoped tx) is now passed.
    expect(audit.recordFor.mock.calls[0].slice(0, 6)).toEqual([
      auth,
      ORG_ID,
      'organization.settings',
      'organization',
      ORG_ID,
      { fields: ['legalName', 'ice', 'rc'] },
    ]);
  });

  it('validates ICE as exactly 15 digits in settings and supplier DTOs', async () => {
    expect(
      await errorsFor(UpdateOrganizationSettingsDto, { ice: '12345' }),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/15 digits/)]));
    expect(
      await errorsFor(UpdateOrganizationSettingsDto, {
        ice: '001234567000089',
        legalName: 'Alpha SARL',
      }),
    ).toHaveLength(0);
    expect(
      await errorsFor(CreateSupplierDto, { name: 'Atlas', ice: 'abc' }),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/15 digits/)]));
  });
});

describe('Product cost/TVA validation', () => {
  it('accepts costPrice and Moroccan TVA rates, rejects others', async () => {
    expect(
      await errorsFor(CreateProductDto, {
        name: 'Laptop',
        sku: 'LAP-1',
        unitPrice: 1000,
        costPrice: 700,
        taxRate: 7,
        warehouseId: 'wh-1',
      }),
    ).toHaveLength(0);
    const messages = await errorsFor(CreateProductDto, {
      name: 'Laptop',
      sku: 'LAP-1',
      unitPrice: 1000,
      costPrice: -5,
      taxRate: 15,
    });
    expect(messages.join(' ')).toMatch(/costPrice/);
    expect(messages.join(' ')).toMatch(/taxRate/);
  });

  it('CSV import rows accept costPrice/taxRate and reject bad rates', () => {
    const ok = validateImportRow({
      name: 'Laptop',
      sku: 'LAP-1',
      unitPrice: 1000,
      costPrice: 700.5,
      taxRate: 10,
    });
    expect(ok).toMatchObject({ row: { costPrice: 700.5, taxRate: 10 } });
    const bad = validateImportRow({
      name: 'Laptop',
      sku: 'LAP-1',
      unitPrice: 1000,
      taxRate: 15,
    });
    expect(bad).toMatchObject({ error: expect.stringMatching(/taxRate/) });
  });
});

describe('MembersService audit wiring', () => {
  it('audits member add with actor and role', async () => {
    const audit = fakeAudit();
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'user-2', email: 'b@example.com' }),
      },
      membership: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'm1',
          userId: 'user-2',
          organizationId: ORG_ID,
          role: 'MEMBER',
          createdAt: new Date(),
          user: { fullName: 'Bee', email: 'b@example.com' },
        }),
      },
      withOrganization: withOrganizationFake(() => prisma),
    };
    const service = new MembersService(prisma as never, audit as never);
    await service.add(auth, { email: 'b@example.com', role: 'MEMBER' });
    // First six args as before; a 7th (the scoped tx) is now passed.
    expect(audit.recordFor.mock.calls[0].slice(0, 6)).toEqual([
      auth,
      ORG_ID,
      'member.add',
      'member',
      'user-2',
      { role: 'MEMBER' },
    ]);
  });
});
