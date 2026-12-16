import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext } from '../common/common';
import { CustomersService } from '../customers/customers.service';
import { InvoicesService } from '../invoices/invoices.service';
import { generateInvoicePdf } from '../invoices/invoices.pdf';
import { OrdersService } from '../orders/orders.service';
import { PromosController } from './promos.controller';
import { CreatePromoDto } from './promos.dto';
import {
  PromosService,
  allocateProportionalCents,
  computeCustomerDiscountCents,
  computePromoDiscountCents,
  validatePromoDefinition,
} from './promos.service';
import { CustomerReturnsService } from '../returns/returns.service';

const ORG = 'org-1';
const member: AuthContext = { userId: 'u1', organizationId: ORG, role: 'MEMBER' };
const admin: AuthContext = { ...member, role: 'ADMIN' };
const viewer: AuthContext = { ...member, role: 'VIEWER' };
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });
const fakeAlerts = () => ({ scheduleEvaluate: jest.fn() });

function errorCode(error: unknown): string {
  const response = (error as BadRequestException).getResponse() as {
    code?: string;
  };
  return response.code ?? '';
}

async function expectPromoError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    expect(errorCode(error)).toBe(code);
    return;
  }
  throw new Error(`Expected ${code} rejection, but the call succeeded.`);
}

/* ------------------------------------------------------------ pure math */

describe('discount math (integer cents)', () => {
  it('PERCENT rounds half-up on the HT subtotal', () => {
    // 10% of 1059.97 = 105.997 -> 106.00
    expect(computePromoDiscountCents('PERCENT', '10.00', 105997)).toBe(10600);
    // 12.5% of 1059.97 = 132.49625 -> 132.50
    expect(computeCustomerDiscountCents('12.50', 105997)).toBe(13250);
    expect(computePromoDiscountCents('PERCENT', 90, 10000)).toBe(9000);
    expect(computePromoDiscountCents('PERCENT', 0, 10000)).toBe(0);
  });

  it('FIXED is capped at the subtotal (order can reach 0, never negative)', () => {
    expect(computePromoDiscountCents('FIXED', '50.00', 105997)).toBe(5000);
    expect(computePromoDiscountCents('FIXED', '2000.00', 105997)).toBe(105997);
    expect(computePromoDiscountCents('FIXED', '50.00', 0)).toBe(0);
  });

  it('customer pricing: 0/unset means no discount, >90 is clamped', () => {
    expect(computeCustomerDiscountCents(0, 10000)).toBe(0);
    expect(computeCustomerDiscountCents(undefined, 10000)).toBe(0);
    expect(computeCustomerDiscountCents(95, 10000)).toBe(9000);
  });

  it('allocateProportionalCents sums exactly (largest remainder)', () => {
    // Invoice example below: gross 200.00 + 19.99, discount 21.99.
    // Exact shares 19.9909.. and 1.9990.. -> floors 1999/199, the
    // leftover cent goes to the larger remainder (second line).
    expect(allocateProportionalCents([20000, 1999], 2199)).toEqual([
      1999, 200,
    ]);
    expect(allocateProportionalCents([100, 100, 100], 100)).toEqual([
      34, 33, 33,
    ]);
    expect(allocateProportionalCents([5000], 5000)).toEqual([5000]);
    expect(allocateProportionalCents([5000, 0], 1000)).toEqual([1000, 0]);
    expect(allocateProportionalCents([5000], 0)).toEqual([0]);
    // Quantity weights splitting a cent total (return condition lines).
    expect(allocateProportionalCents([1, 2], 3000)).toEqual([1000, 2000]);
  });
});

describe('validatePromoDefinition', () => {
  const base = {
    type: 'PERCENT' as const,
    value: 10,
    minSubtotalHt: null,
    maxUses: null,
    validFrom: null,
    validUntil: null,
  };

  it('accepts PERCENT 0-90 and FIXED > 0', () => {
    expect(() => validatePromoDefinition(base)).not.toThrow();
    expect(() => validatePromoDefinition({ ...base, value: 90 })).not.toThrow();
    expect(() => validatePromoDefinition({ ...base, value: 0 })).not.toThrow();
    expect(() =>
      validatePromoDefinition({ ...base, type: 'FIXED', value: 0.01 }),
    ).not.toThrow();
  });

  it('rejects PERCENT > 90 / < 0 and FIXED <= 0 with a code', () => {
    for (const def of [
      { ...base, value: 90.01 },
      { ...base, value: -1 },
      { ...base, type: 'FIXED' as const, value: 0 },
      { ...base, type: 'FIXED' as const, value: -5 },
    ]) {
      try {
        validatePromoDefinition(def);
        throw new Error('should have thrown');
      } catch (error) {
        expect(errorCode(error)).toBe('PROMO_VALUE_INVALID');
      }
    }
  });

  it('rejects inverted dates, bad maxUses and maxUses below usedCount', () => {
    const cases: [object, string, number?][] = [
      [
        {
          ...base,
          validFrom: new Date('2027-01-02T00:00:00Z'),
          validUntil: new Date('2027-01-01T00:00:00Z'),
        },
        'PROMO_DATES_INVALID',
      ],
      [{ ...base, maxUses: 0 }, 'PROMO_MAX_USES_INVALID'],
      [{ ...base, maxUses: 2.5 }, 'PROMO_MAX_USES_INVALID'],
      [{ ...base, maxUses: 3 }, 'PROMO_MAX_USES_INVALID', 5],
      [{ ...base, minSubtotalHt: -1 }, 'PROMO_MIN_SUBTOTAL_INVALID'],
    ];
    for (const [def, code, used] of cases) {
      try {
        validatePromoDefinition(def as never, used ?? 0);
        throw new Error('should have thrown');
      } catch (error) {
        expect(errorCode(error)).toBe(code);
      }
    }
  });
});

describe('CreatePromoDto', () => {
  it('upper-cases the code and accepts a full definition', async () => {
    const dto = plainToInstance(CreatePromoDto, {
      code: ' bienvenue10 ',
      type: 'PERCENT',
      value: 10,
      minSubtotalHt: 100,
      maxUses: 50,
      validFrom: '2026-12-01',
      validUntil: '2026-12-31T23:59:59.999Z',
      customerId: null,
    });
    expect(dto.code).toBe('BIENVENUE10');
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects bad codes, types and fractional cents', async () => {
    for (const payload of [
      { code: 'x', type: 'PERCENT', value: 10 },
      { code: 'bad code!', type: 'PERCENT', value: 10 },
      { code: 'OK10', type: 'BOGO', value: 10 },
      { code: 'OK10', type: 'PERCENT', value: 10.005 },
      { code: 'OK10', type: 'PERCENT', value: 10, maxUses: 0 },
    ]) {
      const errors = await validate(plainToInstance(CreatePromoDto, payload));
      expect(errors.length).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------ promo CRUD */

function makePromos() {
  const rows: Record<string, unknown>[] = [];
  const prisma: any = {
    promoCode: {
      findMany: jest.fn(async ({ where }: never) =>
        rows.filter(
          (r) => r.organizationId === (where as { organizationId: string }).organizationId,
        ),
      ),
      findFirst: jest.fn(async ({ where }: never) => {
        const w = where as Record<string, unknown>;
        return (
          rows.find(
            (r) =>
              r.organizationId === w.organizationId &&
              (w.id === undefined || r.id === w.id) &&
              (w.code === undefined || r.code === w.code) &&
              (w.id === undefined ||
                typeof w.id !== 'object' ||
                r.id !== (w.id as { not: string }).not),
          ) ?? null
        );
      }),
      create: jest.fn(async ({ data }: never) => {
        const row = {
          id: `promo-${rows.length + 1}`,
          usedCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...(data as object),
        };
        rows.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: never) => {
        const row = rows.find((r) => r.id === (where as { id: string }).id)!;
        Object.assign(row, data);
        return row;
      }),
      delete: jest.fn(async ({ where }: never) => {
        const index = rows.findIndex(
          (r) => r.id === (where as { id: string }).id,
        );
        return rows.splice(index, 1)[0];
      }),
    },
    customer: {
      findFirst: jest.fn(async ({ where }: never) => {
        const w = where as { id: string; organizationId: string };
        return w.id === 'cu1' && w.organizationId === ORG ? { id: 'cu1' } : null;
      }),
    },
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
    ),
  };
  const audit = fakeAudit();
  const service = new PromosService(prisma as never, audit as never);
  return { service, prisma, rows, audit };
}

describe('PromosService CRUD', () => {
  it('creates, lists tenant-scoped, audits, and serialises money', async () => {
    const { service, prisma, rows, audit } = makePromos();
    const created = await service.create(
      ORG,
      {
        code: 'bienvenue10',
        type: 'PERCENT',
        value: 10,
        minSubtotalHt: 100,
        maxUses: 50,
        validFrom: '2026-12-01T00:00:00.000Z',
        validUntil: '2026-12-31T23:59:59.999Z',
      },
      admin,
    );
    expect(created).toMatchObject({
      code: 'BIENVENUE10',
      type: 'PERCENT',
      value: '10.00',
      minSubtotalHt: '100.00',
      maxUses: 50,
      usedCount: 0,
      active: true,
      customerId: null,
    });
    rows.push({ id: 'other', organizationId: 'org-2', code: 'X1' });
    const list = await service.list(ORG);
    expect(list).toHaveLength(1);
    expect(audit.recordFor).toHaveBeenCalledWith(
      admin,
      ORG,
      'promo.create',
      'promo_code',
      created.id,
      expect.objectContaining({ code: 'BIENVENUE10' }),
      // Audit row is written inside the org-scoped transaction.
      prisma,
    );
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG,
      expect.any(Function),
    );
  });

  it('rejects invalid definitions and duplicate codes (409)', async () => {
    const { service } = makePromos();
    await expectPromoError(
      service.create(ORG, { code: 'A1', type: 'PERCENT', value: 95 }, admin),
      'PROMO_VALUE_INVALID',
    );
    await expectPromoError(
      service.create(ORG, { code: 'A1', type: 'FIXED', value: 0 }, admin),
      'PROMO_VALUE_INVALID',
    );
    await service.create(ORG, { code: 'A1', type: 'PERCENT', value: 10 }, admin);
    await expect(
      service.create(ORG, { code: 'a1', type: 'FIXED', value: 5 }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a customer restriction pointing outside the tenant', async () => {
    const { service } = makePromos();
    await expect(
      service.create(
        ORG,
        { code: 'VIP1', type: 'PERCENT', value: 20, customerId: 'cu-other' },
        admin,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const ok = await service.create(
      ORG,
      { code: 'VIP1', type: 'PERCENT', value: 20, customerId: 'cu1' },
      admin,
    );
    expect(ok.customerId).toBe('cu1');
  });

  it('update validates the merged definition (type switch, maxUses floor)', async () => {
    const { service, rows } = makePromos();
    const created = await service.create(
      ORG,
      { code: 'FIX500', type: 'FIXED', value: 500, maxUses: 10 },
      admin,
    );
    // Switching to PERCENT keeps value 500 -> invalid merged row.
    await expectPromoError(
      service.update(ORG, created.id as string, { type: 'PERCENT' }, admin),
      'PROMO_VALUE_INVALID',
    );
    rows[0].usedCount = 7;
    await expectPromoError(
      service.update(ORG, created.id as string, { maxUses: 5 }, admin),
      'PROMO_MAX_USES_INVALID',
    );
    const updated = await service.update(
      ORG,
      created.id as string,
      { active: false, maxUses: null, customerId: 'cu1' },
      admin,
    );
    expect(updated).toMatchObject({ active: false, maxUses: null, customerId: 'cu1' });
    await expect(service.get('org-2', created.id as string)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.remove(ORG, created.id as string, admin)).resolves.toEqual({
      id: created.id,
      deleted: true,
    });
  });
});

describe('PromosController role floors (MEMBER+ read, ADMIN+ write)', () => {
  const service = {
    list: jest.fn().mockResolvedValue([]),
    get: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}),
    remove: jest.fn().mockResolvedValue({}),
  };
  const controller = new PromosController(service as never);

  it('VIEWER cannot read promo codes; MEMBER can', async () => {
    expect(() => controller.list(viewer)).toThrow(ForbiddenException);
    await expect(controller.list(member)).resolves.toEqual([]);
  });

  it('MEMBER cannot write; ADMIN can', async () => {
    const dto = { code: 'A1', type: 'PERCENT', value: 10 } as never;
    expect(() => controller.create(member, dto)).toThrow(ForbiddenException);
    expect(() => controller.update(member, 'p1', {})).toThrow(ForbiddenException);
    expect(() => controller.remove(member, 'p1')).toThrow(ForbiddenException);
    await expect(controller.create(admin, dto)).resolves.toEqual({});
  });
});

/* ------------------------------------------------- orders with discounts */

const CUSTOMER = {
  id: 'cu1',
  name: 'Sara Benali',
  archivedAt: null,
  discountPercent: '0.00',
};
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
// Subtotal for 1 laptop + 3 mice: 1000.00 + 59.97 = 1059.97 HT.
const ORDER_ITEMS = [
  { productId: 'p1', quantity: 1 },
  { productId: 'p2', quantity: 3 },
];

function promoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'promo-1',
    organizationId: ORG,
    code: 'SAVE10',
    type: 'PERCENT',
    value: '10.00',
    minSubtotalHt: null,
    maxUses: null,
    usedCount: 0,
    validFrom: null,
    validUntil: null,
    active: true,
    customerId: null,
    ...overrides,
  };
}

function makeOrders(promo: Record<string, unknown> | null = promoRow()) {
  const tx = {
    customer: { findFirst: jest.fn().mockResolvedValue(CUSTOMER) },
    product: {
      findMany: jest.fn().mockResolvedValue([LAPTOP, MOUSE]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    promoCode: {
      findFirst: jest.fn().mockResolvedValue(promo),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    salesOrder: {
      create: jest.fn(async ({ data }: never) => ({
        id: 'order-12345678',
        customerName: 'Sara Benali',
        status: 'CONFIRMED',
        createdAt: new Date(),
        ...(data as object),
        items: (data as { items: { create: object[] } }).items.create.map(
          (item, i) => ({ id: `item-${i}`, ...item }),
        ),
      })),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findFirstOrThrow: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    warehouse: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'wh-main',
        organizationId: ORG,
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
    // Shared delegate so prisma.* and tx.* assertions both record.
    salesOrder: tx.salesOrder,
    withOrganization: jest.fn(
      async (_org: string, fn: (t: unknown) => unknown) =>
        fn(Object.assign({}, prisma, tx)),
    ),
  };
  const service = new OrdersService(
    prisma as never,
    fakeAudit() as never,
    fakeAlerts() as never,
  );
  return { service, prisma, tx };
}

describe('OrdersService.create with discounts', () => {
  it('applies a PERCENT promo, claims one use atomically, snapshots the label', async () => {
    const { service, tx } = makeOrders(promoRow({ maxUses: 5, usedCount: 2 }));
    const { order, replayed } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k-promo',
      items: ORDER_ITEMS,
      promoCode: ' save10 ',
    });
    expect(replayed).toBe(false);
    // 1059.97 - 106.00 = 953.97
    expect(order).toMatchObject({
      subtotal: '1059.97',
      discountTotal: '106.00',
      discountLabel: 'Promo SAVE10 (-10%)',
      promoCodeId: 'promo-1',
      total: '953.97',
    });
    // Conditional claim: active + validity window + usedCount < maxUses.
    expect(tx.promoCode.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'promo-1',
        organizationId: ORG,
        active: true,
        AND: [
          { OR: [{ validFrom: null }, { validFrom: { lte: expect.any(Date) } }] },
          { OR: [{ validUntil: null }, { validUntil: { gte: expect.any(Date) } }] },
          { usedCount: { lt: 5 } },
        ],
      },
      data: { usedCount: { increment: 1 } },
    });
    const data = (tx.salesOrder.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({
      total: '953.97',
      discountTotal: '106.00',
      discountLabel: 'Promo SAVE10 (-10%)',
      promoCodeId: 'promo-1',
    });
  });

  it('FIXED promo is capped at the subtotal (total 0.00)', async () => {
    const { service } = makeOrders(
      promoRow({ code: 'BIG', type: 'FIXED', value: '2000.00' }),
    );
    const { order } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k-fixed',
      items: ORDER_ITEMS,
      promoCode: 'BIG',
    });
    expect(order).toMatchObject({
      discountTotal: '1059.97',
      discountLabel: 'Promo BIG (-2000.00 MAD)',
      total: '0.00',
    });
  });

  it('rejects unusable codes with a clear code, before touching stock', async () => {
    const cases: [Record<string, unknown> | null, string][] = [
      [null, 'PROMO_NOT_FOUND'],
      [promoRow({ active: false }), 'PROMO_INACTIVE'],
      [
        promoRow({ validFrom: new Date(Date.now() + 86_400_000) }),
        'PROMO_NOT_YET_VALID',
      ],
      [
        promoRow({ validUntil: new Date(Date.now() - 86_400_000) }),
        'PROMO_EXPIRED',
      ],
      [promoRow({ customerId: 'cu-other' }), 'PROMO_CUSTOMER_MISMATCH'],
      [promoRow({ minSubtotalHt: '2000.00' }), 'PROMO_MIN_SUBTOTAL'],
      [promoRow({ maxUses: 3, usedCount: 3 }), 'PROMO_EXHAUSTED'],
    ];
    for (const [promo, code] of cases) {
      const { service, tx } = makeOrders(promo);
      await expectPromoError(
        service.create(ORG, {
          customerId: 'cu1',
          idempotencyKey: `k-${code}`,
          items: ORDER_ITEMS,
          promoCode: 'SAVE10',
        }),
        code,
      );
      expect(tx.salesOrder.create).not.toHaveBeenCalled();
      expect(tx.stockLevel.updateMany).not.toHaveBeenCalled();
      expect(tx.promoCode.updateMany).not.toHaveBeenCalled();
    }
  });

  it('maxUses race: conditional claim matching 0 rows rejects as exhausted', async () => {
    // First read sees one use left; a concurrent order takes it, so
    // the conditional update matches nothing and the re-read shows
    // the code exhausted. The whole transaction rolls back.
    const { service, tx } = makeOrders(promoRow({ maxUses: 1, usedCount: 0 }));
    tx.promoCode.updateMany.mockResolvedValue({ count: 0 });
    tx.promoCode.findFirst
      .mockResolvedValueOnce(promoRow({ maxUses: 1, usedCount: 0 }))
      .mockResolvedValueOnce(promoRow({ maxUses: 1, usedCount: 1 }));
    await expectPromoError(
      service.create(ORG, {
        customerId: 'cu1',
        idempotencyKey: 'k-race',
        items: ORDER_ITEMS,
        promoCode: 'SAVE10',
      }),
      'PROMO_EXHAUSTED',
    );
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
  });

  it('customer discountPercent applies when no promo code is given', async () => {
    const { service, tx } = makeOrders();
    tx.customer.findFirst.mockResolvedValue({
      ...CUSTOMER,
      discountPercent: '12.50',
    });
    const { order } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k-customer',
      items: ORDER_ITEMS,
    });
    // 1059.97 - 132.50 = 927.47
    expect(order).toMatchObject({
      discountTotal: '132.50',
      discountLabel: 'Customer discount (-12.5%)',
      promoCodeId: null,
      total: '927.47',
    });
    expect(tx.promoCode.findFirst).not.toHaveBeenCalled();
  });

  it('promo code wins over customer pricing (no stacking)', async () => {
    const { service, tx } = makeOrders();
    tx.customer.findFirst.mockResolvedValue({
      ...CUSTOMER,
      discountPercent: '50.00',
    });
    const { order } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k-both',
      items: ORDER_ITEMS,
      promoCode: 'SAVE10',
    });
    expect(order.discountTotal).toBe('106.00');
    expect(order.total).toBe('953.97');
  });

  it('idempotent replay never claims a second promo use', async () => {
    const { service, prisma, tx } = makeOrders();
    prisma.salesOrder.findFirst.mockResolvedValue({
      id: 'order-1',
      customerId: 'cu1',
      customerName: 'Sara Benali',
      warehouseId: 'wh-main',
      status: 'CONFIRMED',
      total: '953.97',
      discountTotal: '106.00',
      discountLabel: 'Promo SAVE10 (-10%)',
      promoCodeId: 'promo-1',
      createdAt: new Date(),
      items: [
        { id: 'i1', productId: 'p1', quantity: 1 },
        { id: 'i2', productId: 'p2', quantity: 3 },
      ],
    });
    const { order, replayed } = await service.create(ORG, {
      customerId: 'cu1',
      idempotencyKey: 'k-promo',
      items: ORDER_ITEMS,
      promoCode: 'SAVE10',
    });
    expect(replayed).toBe(true);
    expect(order.total).toBe('953.97');
    // Replay lookup is a tenant read inside the org-scoped
    // transaction, but it must never claim a second promo use.
    expect(prisma.withOrganization).toHaveBeenCalledTimes(1);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG,
      expect.any(Function),
    );
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
    expect(tx.promoCode.updateMany).not.toHaveBeenCalled();
  });
});

describe('OrdersService.cancel restores the promo use once', () => {
  const confirmed = {
    id: 'order-12345678',
    customerId: 'cu1',
    customerName: 'Sara Benali',
    warehouseId: 'wh-main',
    status: 'CONFIRMED',
    total: '953.97',
    discountTotal: '106.00',
    discountLabel: 'Promo SAVE10 (-10%)',
    promoCodeId: 'promo-1',
    createdAt: new Date(),
    items: [
      {
        id: 'i1',
        productId: 'p1',
        productName: 'Laptop Pro',
        sku: 'LAP-001',
        unitPrice: '1000.00',
        quantity: 1,
        lineTotal: '1000.00',
      },
    ],
  };

  it('decrements usedCount on CONFIRMED -> CANCELLED only', async () => {
    const { service, tx } = makeOrders();
    tx.salesOrder.findFirst.mockResolvedValue(confirmed);
    tx.salesOrder.findFirstOrThrow.mockResolvedValue({
      ...confirmed,
      status: 'CANCELLED',
    });
    tx.product.findMany.mockResolvedValue([{ id: 'p1', trackLots: false }]);
    const order = await service.cancel(ORG, confirmed.id);
    expect(order.status).toBe('CANCELLED');
    expect(tx.promoCode.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.promoCode.updateMany).toHaveBeenCalledWith({
      where: { id: 'promo-1', organizationId: ORG, usedCount: { gt: 0 } },
      data: { usedCount: { decrement: 1 } },
    });

    // Second cancel is the idempotent no-op: no second decrement.
    const second = makeOrders();
    second.tx.salesOrder.findFirst.mockResolvedValue({
      ...confirmed,
      status: 'CANCELLED',
    });
    await second.service.cancel(ORG, confirmed.id);
    expect(second.tx.promoCode.updateMany).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------ invoices */

describe('InvoicesService with an order discount (hand-checked)', () => {
  // Order: 2 x 100.00 HT @20% + 1 x 19.99 HT @7% = 219.99 gross HT.
  // Discount 21.99 allocated largest-remainder: 19.99 / 2.00.
  // Discounted HT: 180.01 / 17.99 -> subtotalHt 198.00 (= order total).
  // TVA on discounted HT: round(180.01*20%)=36.00,
  // round(17.99*7%)=round(1.2593)=1.26 -> totalTva 37.26, TTC 235.26.
  function makeInvoices() {
    const tx = {
      salesOrder: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'order-1',
          organizationId: ORG,
          customerId: 'cu1',
          customerName: 'Sara Benali',
          status: 'CONFIRMED',
          total: '198.00',
          discountTotal: '21.99',
          discountLabel: 'Promo SAVE10 (-10%)',
          promoCodeId: 'promo-1',
          customer: { name: 'Sara Benali', email: null, phone: null, address: null },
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
        }),
      },
      invoice: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(async ({ data }: never) => ({
          id: 'inv-1',
          createdAt: new Date(),
          updatedAt: new Date(),
          paidAt: null,
          ...(data as object),
        })),
      },
      organization: {
        findUnique: jest.fn().mockResolvedValue({ id: ORG, name: 'Alpha' }),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', taxRate: 20 },
          { id: 'p2', taxRate: 7 },
        ]),
      },
      invoiceCounter: { upsert: jest.fn().mockResolvedValue({ lastNumber: 1 }) },
    };
    const prisma: any = {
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
    return { service, tx };
  }

  it('allocates the discount per line and charges TVA on discounted HT', async () => {
    const { service, tx } = makeInvoices();
    const invoice = await service.create(member, { orderId: 'order-1' });
    expect(invoice).toMatchObject({
      subtotalHt: '198.00',
      discountHt: '21.99',
      discountLabel: 'Promo SAVE10 (-10%)',
      totalTva: '37.26',
      totalTtc: '235.26',
    });
    const lines = (tx.invoice.create.mock.calls[0][0] as { data: { lines: unknown[] } }).data.lines;
    expect(lines).toEqual([
      expect.objectContaining({
        productId: 'p1',
        grossLineHt: '200.00',
        discountHt: '19.99',
        lineHt: '180.01',
        lineTva: '36.00',
        lineTtc: '216.01',
      }),
      expect.objectContaining({
        productId: 'p2',
        grossLineHt: '19.99',
        discountHt: '2.00',
        lineHt: '17.99',
        lineTva: '1.26',
        lineTtc: '19.25',
      }),
    ]);
  });

  it('PDF renders with and without a discount line (FR + EN)', async () => {
    const base = {
      number: 'FAC-2026-0001',
      issuedAt: new Date(),
      dueDate: new Date(),
      status: 'ISSUED',
      subtotalHt: '198.00',
      totalTva: '37.26',
      totalTtc: '235.26',
      customerSnapshot: { name: 'Sara Benali' },
      orgSnapshot: { name: 'Alpha' },
      lines: [
        {
          productName: 'Laptop',
          sku: 'LAP-1',
          quantity: 2,
          unitPrice: '100.00',
          taxRate: 20,
          lineHt: '180.01',
        },
      ],
    };
    for (const locale of ['fr', 'en'] as const) {
      const withDiscount = await generateInvoicePdf(
        { ...base, discountHt: '21.99', discountLabel: 'Promo SAVE10 (-10%)' },
        locale,
      );
      expect(withDiscount.subarray(0, 4).toString()).toBe('%PDF');
      const without = await generateInvoicePdf(base, locale);
      expect(without.subarray(0, 4).toString()).toBe('%PDF');
    }
  });
});

/* ------------------------------------------------------------- returns */

describe('CustomerReturnsService credits the discounted price', () => {
  // Order: 3 x 33.33 = 99.99 HT, discount 10.00 -> paid 89.99 HT.
  // Cumulative credit: 1 unit 30.00, 2 units 59.99, 3 units 89.99.
  function makeReturns(priorReturnedQty = 0) {
    const order = {
      id: 'order-1',
      organizationId: ORG,
      customerId: 'cu1',
      customerName: 'Sara Benali',
      warehouseId: 'wh-main',
      status: 'CONFIRMED',
      total: '89.99',
      discountTotal: '10.00',
      discountLabel: 'Promo SAVE10 (-10%)',
      promoCodeId: 'promo-1',
      customer: { name: 'Sara Benali', email: null, phone: null, address: null },
      items: [
        {
          id: 'i1',
          productId: 'p1',
          productName: 'Article',
          sku: 'ART-1',
          unitPrice: '33.33',
          costPrice: '20.00',
          quantity: 3,
          lineTotal: '99.99',
          lotAllocations: null,
        },
      ],
    };
    const tx = {
      salesOrder: { findFirst: jest.fn().mockResolvedValue(order) },
      organization: {
        findUnique: jest.fn().mockResolvedValue({ id: ORG, name: 'Alpha' }),
      },
      customerReturn: {
        findMany: jest.fn(async (args: { select?: unknown } = {}) =>
          // withCredit's batched credit read (select) vs the
          // prior-returns read inside create (include items).
          args.select
            ? []
            : priorReturnedQty > 0
              ? [
                  {
                    id: 'ret-0',
                    items: [
                      {
                        orderItemId: 'i1',
                        quantity: priorReturnedQty,
                        condition: 'RESELLABLE',
                        lotAllocations: null,
                      },
                    ],
                  },
                ]
              : [],
        ),
        create: jest.fn(async ({ data }: never) => ({
          id: 'ret-1',
          createdAt: new Date(),
          updatedAt: new Date(),
          cancelledAt: null,
          ...(data as object),
          items: (data as { items: { create: object[] } }).items.create.map(
            (item, i) => ({ id: `ri-${i}`, ...item }),
          ),
        })),
      },
      warehouse: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'wh-main',
          organizationId: ORG,
          name: 'Main warehouse',
          isDefault: true,
          archivedAt: null,
        }),
        create: jest.fn(),
        update: jest.fn(),
      },
      invoice: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', taxRate: 20, trackLots: false },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      customerReturnCounter: {
        upsert: jest.fn().mockResolvedValue({ lastNumber: 1 }),
      },
      stockLevel: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
      },
      stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma: any = {
      // Shared delegates so in-tx and post-commit (withCredit) reads
      // hit the same mocks.
      invoice: tx.invoice,
      customerReturn: tx.customerReturn,
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) =>
          fn(Object.assign({}, prisma, tx)),
      ),
    };
    const service = new CustomerReturnsService(
      prisma as never,
      fakeAudit() as never,
      fakeAlerts() as never,
    );
    return { service, tx };
  }

  it('full return credits 89.99 HT, not the 99.99 gross', async () => {
    const { service } = makeReturns();
    const view = await service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i1', quantity: 3 }],
    } as never);
    expect(view.subtotalHt).toBe('89.99');
    expect(view.totalTva).toBe('18.00'); // round(89.99 * 20%)
    expect(view.totalTtc).toBe('107.99');
    expect(view.items[0]).toMatchObject({
      unitPrice: '33.33', // pre-discount snapshot kept for display
      lineHt: '89.99',
    });
  });

  it('partial returns use cumulative rounding and sum to the paid HT', async () => {
    const first = makeReturns(0);
    const firstView = await first.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i1', quantity: 1 }],
    } as never);
    expect(firstView.subtotalHt).toBe('30.00');

    const second = makeReturns(1);
    const secondView = await second.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i1', quantity: 1 }],
    } as never);
    // cum(2)=59.99 minus cum(1)=30.00 -> 29.99 (not another 30.00).
    expect(secondView.subtotalHt).toBe('29.99');

    const third = makeReturns(2);
    const thirdView = await third.service.create(member, {
      orderId: 'order-1',
      items: [{ orderItemId: 'i1', quantity: 1 }],
    } as never);
    expect(thirdView.subtotalHt).toBe('30.00');
    // 30.00 + 29.99 + 30.00 = 89.99 = discounted line HT exactly.
  });
});

/* ------------------------------------------------------------ customers */

describe('CustomersService discountPercent', () => {
  function makeCustomers() {
    const prisma: any = {
      customer: {
        create: jest.fn(async ({ data }: never) => ({
          id: 'cu-new',
          archivedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...(data as object),
        })),
        findFirst: jest.fn().mockResolvedValue({
          id: 'cu1',
          organizationId: ORG,
          name: 'Sara',
          discountPercent: '0.00',
          archivedAt: null,
        }),
        update: jest.fn(async ({ data }: never) => ({
          id: 'cu1',
          name: 'Sara',
          archivedAt: null,
          ...(data as object),
        })),
      },
      salesOrder: {
        groupBy: jest.fn().mockResolvedValue([]),
      },
      withOrganization: jest.fn(
        async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
      ),
    };
    const service = new CustomersService(prisma as never, fakeAudit() as never);
    return { service, prisma };
  }

  it('ADMIN can create/update standing pricing; it serialises as 2dp', async () => {
    const { service, prisma } = makeCustomers();
    const created = await service.create(
      ORG,
      { name: 'Sara Benali', discountPercent: 12.5 },
      admin,
    );
    expect(created.discountPercent).toBe('12.50');
    expect(
      (prisma.customer.create.mock.calls[0][0] as { data: { discountPercent: string } }).data
        .discountPercent,
    ).toBe(
      '12.50',
    );
    const updated = await service.update(ORG, 'cu1', { discountPercent: 5 }, admin);
    expect(updated.discountPercent).toBe('5.00');
  });

  it('MEMBER cannot attach a discount at creation', async () => {
    const { service } = makeCustomers();
    await expect(
      service.create(ORG, { name: 'Sara Benali', discountPercent: 10 }, member),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const ok = await service.create(ORG, { name: 'Sara Benali' }, member);
    expect(ok.discountPercent).toBe('0.00');
  });
});
