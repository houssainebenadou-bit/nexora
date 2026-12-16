/** Sales, margin and forecast tools. (split from ai-tools.ts) */
import { roundMoney } from '../../common/common';
import { DAY_MS, ToolContext, cents, discountSharesCents, figure, fromCents } from '../shared';
import { AiToolResult } from '../types';

export async function salesSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const prevFrom = new Date(from.getTime() - periodDays * DAY_MS);
  const aggregate = (gte: Date, lt?: Date) =>
    prisma.salesOrder.aggregate({
      where: {
        organizationId,
        status: 'CONFIRMED',
        createdAt: lt ? { gte, lt } : { gte, lte: now },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
  const [current, previous, topProducts, discountedOrders] = await Promise.all([
    aggregate(from),
    aggregate(prevFrom, from),
    prisma.salesOrderItem.groupBy({
      by: ['productId', 'productName', 'sku'],
      where: {
        order: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      },
      _sum: { quantity: true, lineTotal: true },
      orderBy: { _sum: { lineTotal: 'desc' } },
      take: 5,
    }),
    // groupBy sums pre-discount lineTotal; fetch only discounted
    // orders to net each product's allocated discount share out of
    // the displayed top-products revenue (headline revenue above
    // already sums order.total, i.e. after discount). Guarded like
    // the optional delegates: a partial fake without findMany
    // degrades to gross top-products instead of crashing the tool.
    typeof prisma.salesOrder.findMany === 'function'
      ? prisma.salesOrder.findMany({
          where: {
            organizationId,
            status: 'CONFIRMED',
            createdAt: { gte: from, lte: now },
            discountTotal: { gt: 0 },
          },
          select: {
            discountTotal: true,
            items: {
              select: { id: true, productId: true, productName: true, sku: true, lineTotal: true },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const discountByProduct = new Map<string, number>();
  for (const order of discountedOrders) {
    const shares = discountSharesCents(order.items, order.discountTotal);
    order.items.forEach((item, index) => {
      const key = `${item.productId}\0${item.productName}\0${item.sku}`;
      discountByProduct.set(key, (discountByProduct.get(key) ?? 0) + shares[index]);
    });
  }
  const revenueCents = cents(current._sum.total ?? 0);
  const prevRevenueCents = cents(previous._sum.total ?? 0);
  const orders = current._count._all;
  const changePct =
    prevRevenueCents > 0
      ? roundMoney(((revenueCents - prevRevenueCents) / prevRevenueCents) * 100)
      : null;
  return {
    tool: 'sales_summary',
    available: true,
    data: {
      periodDays,
      from: from.toISOString(),
      to: now.toISOString(),
      orders,
      revenue: fromCents(revenueCents),
      avgBasket: orders > 0 ? fromCents(Math.round(revenueCents / orders)) : 0,
      previousPeriod: {
        orders: previous._count._all,
        revenue: fromCents(prevRevenueCents),
      },
      revenueChangePct: changePct,
      // Ranked by net revenue (the DB take-5 is by gross lineTotal,
      // so a heavily discounted product can only drop, never enter).
      topProducts: topProducts
        .map((p) => ({
          name: p.productName,
          sku: p.sku,
          quantitySold: p._sum.quantity ?? 0,
          revenue: fromCents(
            cents(p._sum.lineTotal ?? 0) -
              (discountByProduct.get(`${p.productId}\0${p.productName}\0${p.sku}`) ?? 0),
          ),
        }))
        .sort((a, b) => b.revenue - a.revenue),
    },
    figures: [
      figure(lang, 'revenue', fromCents(revenueCents), 'MAD'),
      figure(lang, 'orders', orders, 'count'),
      ...(changePct !== null
        ? [figure(lang, 'revenueChangePct', changePct, '%')]
        : []),
    ],
  };
}

export async function marginSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const orders = await prisma.salesOrder.findMany({
    where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
    select: {
      id: true,
      discountTotal: true,
      items: {
        select: {
          id: true,
          productId: true,
          productName: true,
          sku: true,
          quantity: true,
          lineTotal: true,
          costPrice: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 2000,
  });
  let revenueCents = 0;
  let costCents = 0;
  const byProduct = new Map<
    string,
    { name: string; sku: string; quantity: number; revenueCents: number; costCents: number }
  >();
  for (const order of orders) {
    // Revenue net of the order discount, allocated per line so the
    // per-product margins below are net too.
    const shares = discountSharesCents(order.items, order.discountTotal);
    order.items.forEach((item, index) => {
      const rev = cents(item.lineTotal) - shares[index];
      const cost = cents(item.costPrice ?? 0) * item.quantity;
      revenueCents += rev;
      costCents += cost;
      const entry = byProduct.get(item.productId) ?? {
        name: item.productName,
        sku: item.sku,
        quantity: 0,
        revenueCents: 0,
        costCents: 0,
      };
      entry.quantity += item.quantity;
      entry.revenueCents += rev;
      entry.costCents += cost;
      byProduct.set(item.productId, entry);
    });
  }
  const productView = (p: { name: string; sku: string; quantity: number; revenueCents: number; costCents: number }) => ({
    name: p.name,
    sku: p.sku,
    quantitySold: p.quantity,
    revenue: fromCents(p.revenueCents),
    margin: fromCents(p.revenueCents - p.costCents),
    marginPct:
      p.revenueCents > 0
        ? roundMoney(((p.revenueCents - p.costCents) / p.revenueCents) * 100)
        : 0,
  });
  const products = [...byProduct.values()].map(productView);
  const marginCents = revenueCents - costCents;
  const marginPct =
    revenueCents > 0 ? roundMoney((marginCents / revenueCents) * 100) : 0;
  return {
    tool: 'margin_summary',
    available: true,
    data: {
      periodDays,
      orders: orders.length,
      truncated: orders.length >= 2000,
      revenue: fromCents(revenueCents),
      cost: fromCents(costCents),
      margin: fromCents(marginCents),
      marginPct,
      topMarginProducts: [...products].sort((a, b) => b.margin - a.margin).slice(0, 5),
      lowestMarginProducts: [...products]
        .filter((p) => p.revenue > 0)
        .sort((a, b) => a.marginPct - b.marginPct)
        .slice(0, 5),
    },
    figures: [
      figure(lang, 'margin', fromCents(marginCents), 'MAD'),
      figure(lang, 'marginPct', marginPct, '%'),
      figure(lang, 'revenue', fromCents(revenueCents), 'MAD'),
    ],
    note: 'Revenue is net of promo/customer discounts; cost uses the costPrice snapshot taken at sale time.',
  };
}

export async function salesForecast(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const from30 = new Date(now.getTime() - 30 * DAY_MS);
  const from60 = new Date(now.getTime() - 60 * DAY_MS);
  const aggregate = (gte: Date, lt?: Date) =>
    prisma.salesOrder.aggregate({
      where: {
        organizationId,
        status: 'CONFIRMED',
        createdAt: lt ? { gte, lt } : { gte, lte: now },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
  const [current, previous, velocity] = await Promise.all([
    aggregate(from30),
    aggregate(from60, from30),
    prisma.salesOrderItem.groupBy({
      by: ['productId', 'productName', 'sku'],
      where: {
        order: { organizationId, status: 'CONFIRMED', createdAt: { gte: from30, lte: now } },
      },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: 5,
    }),
  ]);
  const revenue30Cents = cents(current._sum.total ?? 0);
  const revenuePrevCents = cents(previous._sum.total ?? 0);
  const trendPct =
    revenuePrevCents > 0
      ? roundMoney(((revenue30Cents - revenuePrevCents) / revenuePrevCents) * 100)
      : null;
  // Trend-adjusted projection, clamped so a one-off spike cannot
  // produce an absurd forecast; labelled an estimate everywhere.
  const factor =
    trendPct === null ? 1 : Math.min(1.5, Math.max(0.5, 1 + trendPct / 100));
  const projectedCents = Math.round(revenue30Cents * factor);
  const stocks = velocity.length
    ? await prisma.product.findMany({
        where: { organizationId, id: { in: velocity.map((v) => v.productId) } },
        select: { id: true, stock: true },
      })
    : [];
  const stockById = new Map(stocks.map((p) => [p.id, p.stock]));
  return {
    tool: 'sales_forecast',
    available: true,
    data: {
      method:
        'Last-30-days revenue adjusted by the trend vs the previous 30 days, adjustment clamped to [-50%, +50%]. Estimate only.',
      revenueLast30d: fromCents(revenue30Cents),
      ordersLast30d: current._count._all,
      revenuePrevious30d: fromCents(revenuePrevCents),
      ordersPrevious30d: previous._count._all,
      trendPct,
      dailyAvgRevenue: fromCents(Math.round(revenue30Cents / 30)),
      projectedNext30dRevenue: fromCents(projectedCents),
      projectedNext30dOrders: Math.round(current._count._all * factor),
      topVelocityProducts: velocity.map((v) => {
        const sold = v._sum.quantity ?? 0;
        const stock = stockById.get(v.productId) ?? null;
        return {
          name: v.productName,
          sku: v.sku,
          soldLast30d: sold,
          stock,
          daysOfCover:
            stock !== null && sold > 0
              ? roundMoney(stock / (sold / 30))
              : null,
        };
      }),
    },
    figures: [
      figure(lang, 'projectedNext30Revenue', fromCents(projectedCents), 'MAD'),
      ...(trendPct !== null ? [figure(lang, 'trendPct', trendPct, '%')] : []),
      figure(lang, 'revenue', fromCents(revenue30Cents), 'MAD'),
    ],
    note: 'Forecast is a deterministic estimate from recent sales, not a guarantee; say so.',
  };
}
