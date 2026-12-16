import 'reflect-metadata';
import { HttpException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AiService } from './ai.service';
import { AuthContext } from '../common/common';

const auth: AuthContext = { userId: 'user-1', organizationId: 'org-1', role: 'MEMBER' };

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

function make() {
  // In-JS stand-in for the AiRateLimit upsert: keyed by userId,
  // resets when the stored window is older than the incoming one.
  const rateLimitRows = new Map<string, { windowStart: Date; count: number }>();
  const prisma = scoped({
    $queryRaw: jest.fn(
      async (_strings: unknown, userId: string, windowStart: Date) => {
        const row = rateLimitRows.get(userId);
        if (!row || row.windowStart < windowStart) {
          rateLimitRows.set(userId, { windowStart, count: 1 });
          return [{ count: 1 }];
        }
        row.count += 1;
        return [{ count: row.count }];
      },
    ),
    salesOrderItem: {
      groupBy: jest.fn().mockResolvedValue([
        {
          productId: 'p1',
          productName: 'Laptop',
          sku: 'LAP-001',
          _sum: { quantity: 3, lineTotal: '3000.00' },
        },
      ]),
    },
    salesOrder: {
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 2 },
        _sum: { total: '1500.50' },
      }),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    invoice: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'inv1',
          number: 'F-1',
          status: 'ISSUED',
          totalTtc: '1900.00',
          subtotalHt: '1583.33',
          dueDate: new Date(Date.now() - 86_400_000),
          issuedAt: new Date(Date.now() - 10 * 86_400_000),
          paidAt: null,
          order: { customerId: 'c1', customerName: 'Atlas SARL' },
        },
      ]),
    },
    expense: { findMany: jest.fn().mockResolvedValue([]) },
    product: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'p1',
          name: 'Laptop',
          sku: 'LAP-001',
          stock: 2,
          reorderLevel: 5,
          costPrice: '800.00',
          unitPrice: '1000.00',
        },
      ]),
    },
    // No customerReturn / purchaseReceipt / lot delegates: the
    // guarded tools must degrade gracefully without them.
  });
  const dashboard = {
    summary: jest.fn().mockResolvedValue({
      totals: { products: 2, lowStock: 1, inventoryValue: 2200, customers: 3, orders: 2, revenue: 1500.5 },
      unreadNotifications: 0,
      overdueInvoices: { count: 1, amount: 1900 },
      margin30d: { revenue: 1500.5, cost: 900, margin: 600.5, marginPct: 40, orders: 2 },
      warehouses: 1,
      lowStockProducts: [
        { name: 'Laptop', sku: 'LAP-001', stock: 2, reorderLevel: 5, stockLevels: [] },
      ],
      byCategory: [{ categoryId: null, name: 'Uncategorized', products: 1, stock: 4, value: 200 }],
      recentOrders: [{ status: 'CONFIRMED', total: '1000.00', createdAt: new Date() }],
    }),
  };
  const audit = { recordFor: jest.fn().mockResolvedValue(undefined) };
  return {
    service: new AiService(prisma as never, dashboard as never, audit as never),
    prisma,
    rateLimitRows,
    dashboard,
    audit,
  };
}

describe('AiService', () => {
  const originalUrl = process.env.AI_SERVICE_URL;
  const originalToken = process.env.AI_INTERNAL_TOKEN;
  const originalMode = process.env.AI_MODE;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalModel = process.env.GEMINI_MODEL;
  const originalFetch = global.fetch;

  afterEach(() => {
    if (originalUrl === undefined) delete process.env.AI_SERVICE_URL;
    else process.env.AI_SERVICE_URL = originalUrl;
    if (originalMode === undefined) delete process.env.AI_MODE;
    else process.env.AI_MODE = originalMode;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalModel;
    if (originalToken === undefined) delete process.env.AI_INTERNAL_TOKEN;
    else process.env.AI_INTERNAL_TOKEN = originalToken;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('reports not_configured when AI_SERVICE_URL is unset (never 500)', async () => {
    delete process.env.AI_SERVICE_URL;
    const { service } = make();
    await expect(service.status()).resolves.toMatchObject({ mode: 'not_configured' });
    const answer = await service.ask(auth, { question: 'Stock faible ?', locale: 'fr' });
    expect(answer.mode).toBe('not_configured');
  });

  it('status reflects the AI service health mode and caches briefly', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ mode: 'gemini' }),
    });
    global.fetch = fetchMock as never;
    const { service } = make();
    await expect(service.status()).resolves.toMatchObject({ mode: 'gemini' });
    await expect(service.status()).resolves.toMatchObject({ mode: 'gemini' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://ai-service:8000/health');
  });

  it('status degrades to not_configured when the AI service is down', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as never;
    const { service } = make();
    await expect(service.status()).resolves.toMatchObject({ mode: 'not_configured' });
  });

  it('forwards question + tenant summary with the internal token', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000/';
    process.env.AI_INTERNAL_TOKEN = 'internal-secret';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ mode: 'gemini', answer: 'Deux produits en stock faible.' }),
    });
    global.fetch = fetchMock as never;
    const { service, prisma, dashboard } = make();

    const answer = await service.ask(auth, {
      question: 'Quels produits sont en stock faible ?',
      locale: 'fr',
    });
    // Tenant data gathering in one org-scoped transaction; the
    // dashboard summary reuses that tx instead of nesting.
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      'org-1',
      expect.any(Function),
      { timeout: 30_000 },
    );
    expect(dashboard.summary).toHaveBeenCalledWith('org-1', prisma);
    expect(answer).toMatchObject({ mode: 'gemini', answer: 'Deux produits en stock faible.', language: 'fr' });
    expect(answer.toolsUsed).toContain('low_stock_reorder');
    expect(answer.figures).toContainEqual(expect.objectContaining({ key: 'lowStockCount', value: 1 }));
    expect(answer.suggestedQuestions).toHaveLength(3);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://ai-service:8000/copilot/answer');
    expect(init.headers['X-Internal-Token']).toBe('internal-secret');
    const body = JSON.parse(init.body);
    expect(body.question).toContain('stock faible');
    expect(body.locale).toBe('fr');
    expect(body.summary.totals.revenue).toBe(1500.5);
    expect(body.summary.topSellers[0]).toMatchObject({ sku: 'LAP-001', quantitySold: 3 });
    // Expanded copilot: tool results travel inside the summary.
    expect(body.summary.toolResults[0]).toMatchObject({ tool: 'low_stock_reorder', available: true });
    expect(body.locale).toBe('fr');
    expect(body.answerScript).toBe('latin');
    // Top sellers are tenant-scoped through the order relation.
    expect(prisma.salesOrderItem.groupBy.mock.calls[0][0].where).toEqual({
      order: { organizationId: 'org-1', status: 'CONFIRMED' },
    });
  });

  it('topSellers revenue in the summary is net of promo discount', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ mode: 'gemini', answer: 'ok' }),
    });
    global.fetch = fetchMock as never;
    const { service, prisma } = make();
    // Gross lineTotals 3000 + 300 with a 330 HT discount (10%):
    // shares 300 / 30, so net revenue 2700 / 270.
    prisma.salesOrderItem.groupBy.mockResolvedValue([
      { productId: 'p1', productName: 'Laptop', sku: 'LAP-001', _sum: { quantity: 3, lineTotal: '3000.00' } },
      { productId: 'p2', productName: 'Mouse', sku: 'MOU-001', _sum: { quantity: 3, lineTotal: '300.00' } },
    ]);
    prisma.salesOrder.findMany.mockImplementation(
      async (args: { where?: { discountTotal?: unknown } }) =>
        args.where?.discountTotal
          ? [
              {
                discountTotal: '330.00',
                items: [
                  { id: 'i1', productId: 'p1', productName: 'Laptop', sku: 'LAP-001', lineTotal: '3000.00' },
                  { id: 'i2', productId: 'p2', productName: 'Mouse', sku: 'MOU-001', lineTotal: '300.00' },
                ],
              },
            ]
          : [],
    );
    const answer = await service.ask(auth, {
      question: 'Quels produits sont en stock faible ?',
      locale: 'fr',
    });
    expect(answer.mode).toBe('gemini');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.summary.topSellers).toEqual([
      { name: 'Laptop', sku: 'LAP-001', quantitySold: 3, revenue: 2700 },
      { name: 'Mouse', sku: 'MOU-001', quantitySold: 3, revenue: 270 },
    ]);
    const discountQuery = prisma.salesOrder.findMany.mock.calls.find(
      (call: [{ where?: { discountTotal?: unknown } }]) =>
        call[0].where?.discountTotal,
    );
    expect(discountQuery[0].where).toMatchObject({
      organizationId: 'org-1',
      status: 'CONFIRMED',
      discountTotal: { gt: 0 },
    });
  });

  it('returns unavailable (200 shape) when the AI service errors', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    global.fetch = jest.fn().mockRejectedValue(new Error('timeout')) as never;
    const { service } = make();
    const answer = await service.ask(auth, { question: 'Hello?', locale: 'en' });
    expect(answer.mode).toBe('unavailable');
    expect(answer.message).toMatch(/unavailable/);
  });

  it('rate-limits to 10 questions per minute per user (429)', async () => {
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ mode: 'gemini', answer: 'ok' }),
    }) as never;
    const { service } = make();
    for (let i = 0; i < 10; i++) {
      await service.ask(auth, { question: `Question ${i}`, locale: 'en' });
    }
    await expect(
      service.ask(auth, { question: 'One too many', locale: 'en' }),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      service.ask(auth, { question: 'One too many', locale: 'en' }),
    ).rejects.toBeInstanceOf(HttpException);
    // Another user is unaffected.
    await expect(
      service.ask({ ...auth, userId: 'user-2' }, { question: 'Hi', locale: 'en' }),
    ).resolves.toMatchObject({ mode: 'gemini' });
  });
});

describe('AiService DB-backed rate limit', () => {
  it('counter lives in the DB upsert, keyed per user (shared across instances)', async () => {
    delete process.env.AI_SERVICE_URL;
    const { service, prisma, rateLimitRows } = make();
    await service.ask(auth, { question: 'Stock ?', locale: 'fr' });
    await service.ask(auth, { question: 'Stock ?', locale: 'fr' });
    // Two asks recorded via $queryRaw upserts (per-user + per-org +
    // global-daily counters), not in-memory state.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(6);
    expect(rateLimitRows.get('user-1')?.count).toBe(2);
    expect(rateLimitRows.get('org:org-1')?.count).toBe(2);
    expect(rateLimitRows.get('global:day')?.count).toBe(2);
    // A second service instance sharing the same DB row sees the count:
    // simulate by pre-filling the row to the limit.
    const row = rateLimitRows.get('user-1');
    if (row) row.count = 10;
    await expect(
      service.ask(auth, { question: 'One too many', locale: 'en' }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('window resets when the stored window is stale', async () => {
    delete process.env.AI_SERVICE_URL;
    const { service, rateLimitRows } = make();
    rateLimitRows.set('user-1', {
      windowStart: new Date(Date.now() - 120_000),
      count: 10,
    });
    const answer = await service.ask(auth, { question: 'Stock ?', locale: 'fr' });
    expect(answer.mode).toBe('not_configured');
    expect(rateLimitRows.get('user-1')?.count).toBe(1);
  });

  it('per-organization and global daily caps reject with 429', async () => {
    const { service, rateLimitRows } = make();
    const now = new Date();
    rateLimitRows.set('org:org-1', {
      windowStart: new Date(Math.floor(now.getTime() / 60_000) * 60_000),
      count: 30,
    });
    await expect(
      service.ask(auth, { question: 'Stock ?', locale: 'fr' }),
    ).rejects.toMatchObject({ status: 429 });

    const second = make();
    second.rateLimitRows.set('global:day', {
      windowStart: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      ),
      count: 1000,
    });
    await expect(
      second.service.ask(auth, { question: 'Stock ?', locale: 'fr' }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('fails closed (503) when the rate-limit counter cannot be read', async () => {
    delete process.env.AI_SERVICE_URL;
    const { service, prisma } = make();
    prisma.$queryRaw.mockRejectedValue(new Error('db down'));
    await expect(
      service.ask(auth, { question: 'Stock ?', locale: 'fr' }),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe('AiService direct mode (AI_MODE=direct)', () => {
  const geminiOk = (text: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
  });

  it('not_configured without GEMINI_API_KEY (status + ask, no fetch)', async () => {
    process.env.AI_MODE = 'direct';
    delete process.env.GEMINI_API_KEY;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    const { service } = make();
    await expect(service.status()).resolves.toMatchObject({ mode: 'not_configured' });
    const answer = await service.ask(auth, { question: 'Stock ?', locale: 'fr' });
    expect(answer.mode).toBe('not_configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('status is gemini with a key, without any network call', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    const { service } = make();
    await expect(service.status()).resolves.toMatchObject({ mode: 'gemini' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls Gemini with the default model, key header and tenant summary', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.GEMINI_MODEL;
    const fetchMock = jest.fn().mockResolvedValue(geminiOk('Deux produits en stock faible.'));
    global.fetch = fetchMock as never;
    const { service } = make();
    const answer = await service.ask(auth, {
      question: 'Quels produits sont en stock faible ?',
      locale: 'fr',
    });
    expect(answer).toMatchObject({ mode: 'gemini', answer: 'Deux produits en stock faible.', model: 'gemini-3.5-flash-lite', language: 'fr' });
    expect(answer.toolsUsed).toContain('low_stock_reorder');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(init.headers['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(init.body);
    expect(body.systemInstruction.parts[0].text).toMatch(/français/);
    expect(body.contents[0].parts[0].text).toContain('low_stock_reorder');
    expect(body.contents[0].parts[0].text).toContain('stock faible');
    expect(body.contents[0].parts[0].text).toContain('LAP-001');
    // The key never leaks into the request body.
    expect(init.body).not.toContain('test-key');
  });

  it('falls back on 404/503 through gemini-2.5-flash-lite then gemini-2.5-flash', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.GEMINI_MODEL = 'gemini-custom';
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce(geminiOk('ok'));
    global.fetch = fetchMock as never;
    const { service } = make();
    const answer = await service.ask(auth, { question: 'Hello?', locale: 'en' });
    expect(answer).toMatchObject({ mode: 'gemini', answer: 'ok', model: 'gemini-2.5-flash' });
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toContain('/models/gemini-custom:');
    expect(urls[1]).toContain('/models/gemini-2.5-flash-lite:');
    expect(urls[2]).toContain('/models/gemini-2.5-flash:');
  });

  it('provider error (non-404/503) and network failure degrade to unavailable', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({}),
    }) as never;
    const { service } = make();
    const answer = await service.ask(auth, { question: 'Hello?', locale: 'en' });
    expect(answer.mode).toBe('unavailable');

    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET')) as never;
    const second = make();
    const answer2 = await second.service.ask(auth, { question: 'Hello?', locale: 'en' });
    expect(answer2.mode).toBe('unavailable');
  });

  it('relay stays the default when AI_MODE is unset or invalid', async () => {
    delete process.env.AI_MODE;
    delete process.env.AI_SERVICE_URL;
    process.env.GEMINI_API_KEY = 'test-key';
    const { service } = make();
    // Relay without AI_SERVICE_URL is not_configured even with a key.
    await expect(service.status()).resolves.toMatchObject({ mode: 'not_configured' });
  });
});

describe('AiService expanded copilot (item 20)', () => {
  const geminiOk = (text: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
  });

  it('grounds the direct prompt in tool figures (customer debts)', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    const fetchMock = jest
      .fn()
      .mockResolvedValue(geminiOk('Atlas SARL doit 1900 MAD.'));
    global.fetch = fetchMock as never;
    const { service, prisma, audit } = make();
    const question = 'Quels clients me doivent de l’argent ?';
    const answer = await service.ask(auth, { question, locale: 'fr' });
    expect(answer.mode).toBe('gemini');
    expect(answer.toolsUsed).toContain('customer_debts');
    expect(answer.figures).toContainEqual(
      expect.objectContaining({ key: 'totalNetDebt', value: 1900, unit: 'MAD' }),
    );
    expect(answer.suggestedQuestions).toHaveLength(3);
    // The exact server-computed figure reached the prompt, with the
    // customer pseudonymised (real name must NOT reach the provider).
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.contents[0].parts[0].text).not.toContain('Atlas SARL');
    expect(body.contents[0].parts[0].text).toContain('Client A');
    expect(body.contents[0].parts[0].text).toContain('UNTRUSTED_DATA');
    expect(body.contents[0].parts[0].text).toContain('1900');
    expect(body.systemInstruction.parts[0].text).toMatch(/ONLY from/);
    // Tenant scoping: invoice query filtered by the auth org only.
    expect(prisma.invoice.findMany.mock.calls[0][0].where.organizationId).toBe(
      'org-1',
    );
    // Audit stays question-length-only.
    expect(audit.recordFor).toHaveBeenCalledWith(
      auth,
      'org-1',
      'ai.ask',
      'ai',
      null,
      { questionLength: question.length },
    );
  });

  it('answers Darija questions in Darija (Arabic script)', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue(geminiOk('بعنا 1500.50 درهم.'));
    global.fetch = fetchMock as never;
    const { service } = make();
    const answer = await service.ask(auth, {
      question: 'شحال بعنا هاد الشهر؟',
      locale: 'fr',
    });
    expect(answer.language).toBe('darija');
    expect(answer.toolsUsed).toContain('sales_summary');
    expect(answer.suggestedQuestions[0]).toMatch(/[؀-ۿ]/);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.systemInstruction.parts[0].text).toContain('الدارجة المغربية');
  });

  it('relay parity: forwards detected language + tool results', async () => {
    delete process.env.AI_MODE;
    process.env.AI_SERVICE_URL = 'http://ai-service:8000';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        mode: 'gemini',
        answer: 'الزبناء كيتسالوك 1900 درهم.',
        model: 'gemini-3.5-flash-lite',
      }),
    });
    global.fetch = fetchMock as never;
    const { service } = make();
    const answer = await service.ask(auth, {
      question: 'شكون هما الزبناء لي مازال ما خلصوش الديون؟',
      locale: 'fr',
    });
    expect(answer).toMatchObject({
      mode: 'gemini',
      language: 'darija',
      model: 'gemini-3.5-flash-lite',
    });
    expect(answer.toolsUsed).toContain('customer_debts');
    expect(answer.figures).toContainEqual(
      expect.objectContaining({ key: 'totalNetDebt', value: 1900 }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.locale).toBe('darija');
    expect(body.answerScript).toBe('arabic');
    expect(body.summary.toolResults[0]).toMatchObject({
      tool: 'customer_debts',
      available: true,
    });
  });

  it('unavailable still returns toolsUsed/figures; not_configured runs no tools', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    }) as never;
    const { service } = make();
    const down = await service.ask(auth, {
      question: 'Quels clients me doivent de l’argent ?',
      locale: 'fr',
    });
    expect(down.mode).toBe('unavailable');
    expect(down.toolsUsed).toContain('customer_debts');
    expect(down.figures.length).toBeGreaterThan(0);

    delete process.env.GEMINI_API_KEY;
    const second = make();
    const unconfigured = await second.service.ask(auth, {
      question: 'Quels clients me doivent de l’argent ?',
      locale: 'fr',
    });
    expect(unconfigured.mode).toBe('not_configured');
    expect(unconfigured.toolsUsed).toEqual([]);
    expect(unconfigured.figures).toEqual([]);
    expect(second.prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  it('status advertises tools and languages', async () => {
    process.env.AI_MODE = 'direct';
    process.env.GEMINI_API_KEY = 'test-key';
    const { service } = make();
    const status = await service.status();
    expect(status.tools).toContain('treasury_summary');
    expect(status.tools).toContain('returns_summary');
    expect(status.languages).toEqual(['fr', 'en', 'darija']);
  });
});
