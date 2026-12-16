import 'reflect-metadata';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  detectLanguage,
  parsePeriodDays,
  runAiTools,
  selectTools,
  suggestedQuestionsFor,
} from './index';

const NOW = new Date('2026-12-16T12:00:00.000Z');
const FR = { language: 'fr', script: 'latin', confident: true } as const;

describe('selectTools (deterministic intent routing)', () => {
  it('routes treasury / expenses questions', () => {
    expect(selectTools('Quelle est ma trésorerie et mes dépenses ?')[0]).toBe(
      'treasury_summary',
    );
    expect(selectTools('What is my cash position?')[0]).toBe('treasury_summary');
    expect(selectTools('شنو هي وضعية الخزينة والمصاريف؟')[0]).toBe(
      'treasury_summary',
    );
  });

  it('routes customer debt questions in FR/EN/Darija', () => {
    expect(selectTools('Quels clients me doivent de l’argent ?')).toContain(
      'customer_debts',
    );
    expect(selectTools('Who owes me money?')).toContain('customer_debts');
    expect(selectTools('شكون هما الزبناء لي مازال ما خلصوش الديون؟')).toContain(
      'customer_debts',
    );
    expect(selectTools('Chkoun mazal ma khallas dyoun?')).toContain(
      'customer_debts',
    );
  });

  it('routes reorder, returns and forecast intents', () => {
    expect(selectTools('What should I reorder? Low stock?')[0]).toBe(
      'low_stock_reorder',
    );
    expect(selectTools('شنو خاصنا نعاودو نطلبو؟ الستوك قليل')).toContain(
      'low_stock_reorder',
    );
    expect(selectTools("Combien de retours et d'avoirs ce mois ?")[0]).toBe(
      'returns_summary',
    );
    expect(selectTools('How many returns and refunds?')).toContain(
      'returns_summary',
    );
    expect(selectTools('Quelle prévision de ventes le mois prochain ?')).toContain(
      'sales_forecast',
    );
    expect(selectTools('Chhal ghadi nbi3o chhar jay?')).toContain(
      'sales_forecast',
    );
    expect(selectTools('شنو هو التوقع ديال الشهر الجاي؟')).toContain(
      'sales_forecast',
    );
  });

  it('routes margin, expiring, dormant, top customers, overdue, sales', () => {
    expect(selectTools('Quels produits ont la meilleure marge ?')).toContain(
      'margin_summary',
    );
    expect(selectTools('Quels lots arrivent à péremption ?')).toContain(
      'expiring_lots',
    );
    expect(selectTools('شنو هما المنتجات لي ما كيتباعوش؟')).toContain(
      'dormant_products',
    );
    expect(selectTools('Who are my top customers?')).toContain('top_customers');
    expect(selectTools('Quelles factures sont en retard ?')).toContain(
      'overdue_invoices',
    );
    expect(selectTools('شحال بعنا هاد الشهر؟')).toContain('sales_summary');
  });

  it('falls back to sales + treasury and caps at 3 tools', () => {
    expect(selectTools('Bonjour, ça va ?')).toEqual([
      'sales_summary',
      'treasury_summary',
    ]);
    const many = selectTools(
      'trésorerie, dettes, marge, retours, stock faible, ventes, prévisions',
    );
    expect(many.length).toBeLessThanOrEqual(3);
  });
});

describe('detectLanguage', () => {
  it('detects French and English', () => {
    expect(detectLanguage('Quels produits sont en stock faible ?')).toMatchObject({
      language: 'fr',
      confident: true,
    });
    expect(detectLanguage('What are my sales this month?')).toMatchObject({
      language: 'en',
      confident: true,
    });
  });

  it('detects Darija in Arabic and Latin script', () => {
    expect(detectLanguage('شحال بعنا هاد الشهر؟')).toEqual({
      language: 'darija',
      script: 'arabic',
      confident: true,
    });
    expect(detectLanguage('Chhal bi3na had chhar?')).toEqual({
      language: 'darija',
      script: 'latin',
      confident: true,
    });
  });

  it('falls back to the client locale without a clear signal', () => {
    expect(detectLanguage('Stock ?', 'en')).toMatchObject({
      language: 'en',
      confident: false,
    });
    expect(detectLanguage('Stock ?')).toMatchObject({ language: 'fr' });
  });
});

describe('parsePeriodDays', () => {
  it('parses explicit and named periods, defaulting to 30', () => {
    expect(parsePeriodDays('ventes des 7 jours')).toBe(7);
    expect(parsePeriodDays('sales last 90 days')).toBe(90);
    expect(parsePeriodDays('ventes cette semaine')).toBe(7);
    expect(parsePeriodDays('ventes du trimestre')).toBe(90);
    expect(parsePeriodDays('ventes cette année')).toBe(365);
    expect(parsePeriodDays('شحال بعنا اليوم؟')).toBe(1);
    expect(parsePeriodDays('ventes ce mois')).toBe(30);
    expect(parsePeriodDays('bonjour')).toBe(30);
  });
});

describe('suggestedQuestionsFor', () => {
  it('localises suggestions and skips tools already used', () => {
    const fr = suggestedQuestionsFor(FR, ['treasury_summary']);
    expect(fr).toHaveLength(3);
    expect(fr.join(' ')).not.toMatch(/trésorerie/);
    const darija = suggestedQuestionsFor(
      { language: 'darija', script: 'arabic', confident: true },
      [],
    );
    expect(darija[0]).toMatch(/[؀-ۿ]/);
  });
});

describe('tool computations (fake prisma)', () => {
  it('low_stock_reorder computes velocity-based suggested quantities', async () => {
    const prisma = {
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', name: 'Laptop', sku: 'LAP-001', stock: 2, reorderLevel: 5, costPrice: '100.00' },
          { id: 'p2', name: 'Mouse', sku: 'MOU-001', stock: 0, reorderLevel: 10, costPrice: '50.00' },
          { id: 'p3', name: 'Desk', sku: 'DSK-001', stock: 50, reorderLevel: 5, costPrice: '200.00' },
        ]),
      },
      salesOrderItem: {
        groupBy: jest.fn().mockResolvedValue([
          { productId: 'p1', _sum: { quantity: 60 } },
        ]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['low_stock_reorder'], 30, FR, NOW,
    );
    expect(result.available).toBe(true);
    const data = result.data as {
      lowStockCount: number;
      products: { sku: string; suggestedQty: number; daysOfCover: number | null }[];
    };
    expect(data.lowStockCount).toBe(2);
    // p1: 2/day velocity -> target max(10, 42) = 42, suggest 40, 1 day cover.
    expect(data.products[0]).toMatchObject({
      sku: 'LAP-001', suggestedQty: 40, daysOfCover: 1,
    });
    // p2: no sales -> target 2x reorder level = 20.
    expect(data.products[1]).toMatchObject({ sku: 'MOU-001', suggestedQty: 20 });
    expect(result.figures).toContainEqual(
      expect.objectContaining({ key: 'estimatedReorderCost', value: 5000 }),
    );
    // Tenant scoping on both queries.
    expect(prisma.product.findMany.mock.calls[0][0].where.organizationId).toBe('org-1');
    expect(
      prisma.salesOrderItem.groupBy.mock.calls[0][0].where.order.organizationId,
    ).toBe('org-1');
  });

  it('customer_debts nets confirmed return credits per invoice', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'inv1', number: 'F-1', totalTtc: '1200.00', dueDate: new Date('2026-12-01'), issuedAt: new Date('2026-11-01'), order: { customerId: 'c1', customerName: 'Atlas SARL' } },
          { id: 'inv2', number: 'F-2', totalTtc: '600.00', dueDate: new Date('2027-01-15'), issuedAt: new Date('2026-12-10'), order: { customerId: 'c1', customerName: 'Atlas SARL' } },
          { id: 'inv3', number: 'F-3', totalTtc: '300.00', dueDate: new Date('2026-12-05'), issuedAt: new Date('2026-11-05'), order: { customerId: 'c2', customerName: 'Sahara Co' } },
        ]),
      },
      customerReturn: {
        findMany: jest.fn().mockResolvedValue([
          { invoiceId: 'inv1', totalTtc: '200.00' },
        ]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['customer_debts'], 30, FR, NOW,
    );
    const data = result.data as {
      totalNetDebt: number;
      totalOverdueAmount: number;
      customers: { customerName: string; netDebt: number }[];
    };
    expect(data.totalNetDebt).toBe(1900);
    expect(data.totalOverdueAmount).toBe(1300);
    // Pseudonymised: real customer names never reach the provider.
    expect(data.customers[0]).toMatchObject({ customerName: 'Client A', netDebt: 1600 });
    expect(JSON.stringify(data)).not.toContain('Atlas SARL');
    expect(JSON.stringify(data)).not.toContain('Sahara Co');
    expect(result.figures).toContainEqual(
      expect.objectContaining({ key: 'totalNetDebt', value: 1900, unit: 'MAD' }),
    );
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org-1',
      status: 'ISSUED',
    });
    expect(prisma.customerReturn.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org-1',
      status: 'CONFIRMED',
    });
  });

  it('treasury_summary mirrors the treasury definitions', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          { status: 'PAID', issuedAt: new Date('2026-12-01'), paidAt: new Date('2026-12-10'), dueDate: new Date('2026-12-31'), subtotalHt: '2000.00', totalTtc: '2400.00' },
          { status: 'ISSUED', issuedAt: new Date('2026-12-05'), paidAt: null, dueDate: new Date('2026-12-10'), subtotalHt: '1000.00', totalTtc: '1200.00' },
          { status: 'ISSUED', issuedAt: new Date('2026-11-01'), paidAt: null, dueDate: new Date('2027-01-01'), subtotalHt: '500.00', totalTtc: '600.00' },
        ]),
      },
      salesOrder: {
        findMany: jest.fn().mockResolvedValue([
          { items: [{ quantity: 2, costPrice: '400.00', lineTotal: '1000.00' }] },
        ]),
      },
      expense: {
        findMany: jest.fn().mockResolvedValue([
          { category: 'RENT', amount: '500.00' },
          { category: 'TRANSPORT', amount: '100.00' },
        ]),
      },
      purchaseReceipt: {
        findMany: jest.fn().mockResolvedValue([{ total: '300.00' }]),
      },
      customerReturn: {
        aggregate: jest.fn().mockResolvedValue({
          _count: { _all: 1 },
          _sum: { subtotalHt: '200.00', totalTva: '40.00', totalTtc: '240.00' },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['treasury_summary'], 30, FR, NOW,
    );
    expect(result.data).toMatchObject({
      invoicedRevenueHt: 3000,
      paidRevenueTtc: 2400,
      unpaidReceivables: 1800,
      overdueReceivables: 1200,
      grossMargin: 200,
      expensesTotal: 600,
      netProfit: -400,
      cashPositionEstimate: 1500,
      returnsCreditTtc: 240,
    });
    for (const delegate of [prisma.invoice, prisma.salesOrder, prisma.expense]) {
      expect(delegate.findMany.mock.calls[0][0].where.organizationId).toBe('org-1');
    }
  });

  it('sales_forecast clamps the trend adjustment', async () => {
    const prisma = {
      salesOrder: {
        aggregate: jest
          .fn()
          .mockResolvedValueOnce({ _count: { _all: 10 }, _sum: { total: '30000.00' } })
          .mockResolvedValueOnce({ _count: { _all: 8 }, _sum: { total: '20000.00' } }),
      },
      salesOrderItem: {
        groupBy: jest.fn().mockResolvedValue([
          { productId: 'p1', productName: 'Laptop', sku: 'LAP-001', _sum: { quantity: 30 } },
        ]),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', stock: 15 }]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['sales_forecast'], 30, FR, NOW,
    );
    expect(result.data).toMatchObject({
      revenueLast30d: 30000,
      trendPct: 50,
      projectedNext30dRevenue: 45000,
    });
    const data = result.data as { topVelocityProducts: { daysOfCover: number }[] };
    expect(data.topVelocityProducts[0].daysOfCover).toBe(15);
  });

  it('returns_summary computes credits and return rate; guards absence', async () => {
    const prisma = {
      customerReturn: {
        aggregate: jest.fn().mockResolvedValue({
          _count: { _all: 2 },
          _sum: { subtotalHt: '1000.00', totalTva: '200.00', totalTtc: '1200.00' },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      customerReturnItem: {
        groupBy: jest
          .fn()
          .mockResolvedValueOnce([
            { condition: 'RESELLABLE', _sum: { quantity: 3, lineTtc: '900.00' } },
            { condition: 'DAMAGED', _sum: { quantity: 1, lineTtc: '300.00' } },
          ])
          .mockResolvedValueOnce([
            { productId: 'p1', productName: 'Laptop', sku: 'LAP-001', _sum: { quantity: 4, lineTtc: '1200.00' } },
          ]),
      },
      salesOrder: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { total: '10000.00' } }),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['returns_summary'], 30, FR, NOW,
    );
    expect(result.data).toMatchObject({
      returnsCount: 2,
      creditTtc: 1200,
      returnRatePct: 10,
    });
    expect(
      prisma.customerReturn.aggregate.mock.calls[0][0].where.organizationId,
    ).toBe('org-1');

    // Without the returns delegate the tool reports unavailable
    // instead of throwing (lights up once the table exists).
    const [missing] = await runAiTools(
      {} as never, 'org-1', ['returns_summary'], 30, FR, NOW,
    );
    expect(missing.available).toBe(false);
    const [missingLots] = await runAiTools(
      {} as never, 'org-1', ['expiring_lots'], 30, FR, NOW,
    );
    expect(missingLots.available).toBe(false);
  });

  it('a failing tool degrades to available:false without leaking errors', async () => {
    const prisma = {
      salesOrder: {
        aggregate: jest.fn().mockRejectedValue(new Error('db exploded: secret')),
        groupBy: jest.fn().mockRejectedValue(new Error('db exploded')),
      },
      salesOrderItem: { groupBy: jest.fn().mockRejectedValue(new Error('x')) },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['sales_summary'], 30, FR, NOW,
    );
    expect(result.available).toBe(false);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  // Discounted order shared by the three tests below: gross lines
  // 1000 + 100, discountTotal 110 (10%) -> order.total 990, discount
  // shares by line gross 100 / 10, cost 400 + 50.
  const discountedOrder = {
    id: 'o1',
    discountTotal: '110.00',
    items: [
      { id: 'i1', productId: 'p1', productName: 'Laptop', sku: 'LAP-001', quantity: 1, lineTotal: '1000.00', costPrice: '400.00' },
      { id: 'i2', productId: 'p2', productName: 'Mouse', sku: 'MOU-001', quantity: 1, lineTotal: '100.00', costPrice: '50.00' },
    ],
  };

  it('sales_summary topProducts revenue is net of promo discount', async () => {
    const prisma = {
      salesOrder: {
        aggregate: jest
          .fn()
          .mockResolvedValueOnce({ _count: { _all: 1 }, _sum: { total: '990.00' } })
          .mockResolvedValueOnce({ _count: { _all: 0 }, _sum: { total: null } }),
        findMany: jest.fn().mockResolvedValue([discountedOrder]),
      },
      salesOrderItem: {
        groupBy: jest.fn().mockResolvedValue([
          { productId: 'p1', productName: 'Laptop', sku: 'LAP-001', _sum: { quantity: 1, lineTotal: '1000.00' } },
          { productId: 'p2', productName: 'Mouse', sku: 'MOU-001', _sum: { quantity: 1, lineTotal: '100.00' } },
        ]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['sales_summary'], 30, FR, NOW,
    );
    const data = result.data as {
      revenue: number;
      topProducts: { sku: string; revenue: number }[];
    };
    expect(data.revenue).toBe(990);
    expect(data.topProducts).toEqual([
      { name: 'Laptop', sku: 'LAP-001', quantitySold: 1, revenue: 900 },
      { name: 'Mouse', sku: 'MOU-001', quantitySold: 1, revenue: 90 },
    ]);
    expect(prisma.salesOrder.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org-1',
      status: 'CONFIRMED',
      discountTotal: { gt: 0 },
    });
  });

  it('margin_summary revenue/margin (total and per product) are net of promo discount', async () => {
    const prisma = {
      salesOrder: { findMany: jest.fn().mockResolvedValue([discountedOrder]) },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['margin_summary'], 30, FR, NOW,
    );
    const data = result.data as {
      revenue: number;
      cost: number;
      margin: number;
      marginPct: number;
      topMarginProducts: { sku: string; revenue: number; margin: number }[];
    };
    expect(data).toMatchObject({
      revenue: 990,
      cost: 450,
      margin: 540,
      marginPct: 54.55,
    });
    expect(data.topMarginProducts).toEqual([
      expect.objectContaining({ sku: 'LAP-001', revenue: 900, margin: 500 }),
      expect.objectContaining({ sku: 'MOU-001', revenue: 90, margin: 40 }),
    ]);
  });

  it('treasury_summary salesRevenue/grossMargin are net of promo discount', async () => {
    const prisma = {
      invoice: { findMany: jest.fn().mockResolvedValue([]) },
      salesOrder: { findMany: jest.fn().mockResolvedValue([discountedOrder]) },
      expense: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      customerReturn: {
        aggregate: jest.fn().mockResolvedValue({
          _count: { _all: 0 },
          _sum: { subtotalHt: null, totalTva: null, totalTtc: null },
        }),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['treasury_summary'], 30, FR, NOW,
    );
    expect(result.data).toMatchObject({
      salesRevenue: 990,
      cogs: 450,
      grossMargin: 540,
      netProfit: 540,
    });
  });

  it('dormant_products finds stocked products with no sale in 90 days', async () => {
    const prisma = {
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', name: 'Laptop', sku: 'LAP-001', stock: 5, costPrice: '100.00', unitPrice: '150.00' },
          { id: 'p2', name: 'Old Phone', sku: 'PHN-001', stock: 10, costPrice: '80.00', unitPrice: '120.00' },
        ]),
      },
      salesOrderItem: {
        groupBy: jest.fn().mockResolvedValue([
          { productId: 'p1', _sum: { quantity: 4 } },
        ]),
      },
    };
    const [result] = await runAiTools(
      prisma as never, 'org-1', ['dormant_products'], 30, FR, NOW,
    );
    expect(result.data).toMatchObject({ dormantCount: 1, totalValueAtCost: 800 });
  });
});
