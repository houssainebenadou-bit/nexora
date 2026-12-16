/** Low-stock, expiring-lots and dormant-products tools. (split from ai-tools.ts) */
import { moneyNumber, roundMoney } from '../../common/common';
import { DAY_MS, ToolContext, figure, optionalDelegate } from '../shared';
import { AiToolResult } from '../types';

export async function lowStockReorder(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const velocityFrom = new Date(now.getTime() - 30 * DAY_MS);
  const [products, velocity] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId, archivedAt: null },
      select: {
        id: true,
        name: true,
        sku: true,
        stock: true,
        reorderLevel: true,
        costPrice: true,
      },
      orderBy: { stock: 'asc' },
      take: 500,
    }),
    prisma.salesOrderItem.groupBy({
      by: ['productId'],
      where: {
        order: {
          organizationId,
          status: 'CONFIRMED',
          createdAt: { gte: velocityFrom, lte: now },
        },
      },
      _sum: { quantity: true },
    }),
  ]);
  const sold30 = new Map(velocity.map((v) => [v.productId, v._sum.quantity ?? 0]));
  const low = products
    .filter((p) => p.stock <= p.reorderLevel)
    .map((p) => {
      const sold = sold30.get(p.id) ?? 0;
      const dailyVelocity = sold / 30;
      // Target cover: max(2x reorder level, 21 days of recent velocity).
      const target = Math.max(p.reorderLevel * 2, Math.ceil(dailyVelocity * 21));
      const suggestedQty = Math.max(target - p.stock, 0);
      return {
        name: p.name,
        sku: p.sku,
        stock: p.stock,
        reorderLevel: p.reorderLevel,
        soldLast30d: sold,
        daysOfCover:
          dailyVelocity > 0 ? roundMoney(p.stock / dailyVelocity) : null,
        suggestedQty,
        estimatedCost: roundMoney(suggestedQty * moneyNumber(p.costPrice)),
      };
    })
    .sort((a, b) => {
      if (a.daysOfCover === null && b.daysOfCover === null) return a.stock - b.stock;
      if (a.daysOfCover === null) return 1;
      if (b.daysOfCover === null) return -1;
      return a.daysOfCover - b.daysOfCover;
    });
  const estimatedCost = roundMoney(
    low.reduce((sum, p) => sum + p.estimatedCost, 0),
  );
  return {
    tool: 'low_stock_reorder',
    available: true,
    data: {
      lowStockCount: low.length,
      suggestedUnitsTotal: low.reduce((s, p) => s + p.suggestedQty, 0),
      estimatedReorderCost: estimatedCost,
      products: low.slice(0, 10),
    },
    figures: [
      figure(lang, 'lowStockCount', low.length, 'count'),
      figure(lang, 'estimatedReorderCost', estimatedCost, 'MAD'),
    ],
    note:
      'suggestedQty is computed in code: target = max(2 x reorderLevel, 21 days of last-30d sales velocity), minus current stock. ' +
      'Present it as a suggestion, not a fact.',
  };
}

export async function expiringLots(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const delegate = optionalDelegate<{
    findMany: (args: unknown) => Promise<
      {
        lotNumber: string;
        expiryDate: Date | string | null;
        quantity: number;
        product: { name: string; sku: string };
        warehouse: { name: string };
      }[]
    >;
    aggregate: (args: unknown) => Promise<{
      _count: { _all: number };
      _sum: { quantity: number | null };
    }>;
  }>(prisma, 'lot');
  if (!delegate) {
    return {
      tool: 'expiring_lots',
      available: false,
      figures: [],
      note: 'Lot tracking is not available in this deployment.',
    };
  }
  const horizon = new Date(now.getTime() + 30 * DAY_MS);
  const [lots, expired, soon] = await Promise.all([
    delegate.findMany({
      where: {
        organizationId,
        quantity: { gt: 0 },
        expiryDate: { not: null, lte: horizon },
      },
      select: {
        lotNumber: true,
        expiryDate: true,
        quantity: true,
        product: { select: { name: true, sku: true } },
        warehouse: { select: { name: true } },
      },
      orderBy: { expiryDate: 'asc' },
      take: 10,
    }),
    delegate.aggregate({
      where: { organizationId, quantity: { gt: 0 }, expiryDate: { lt: now } },
      _count: { _all: true },
      _sum: { quantity: true },
    }),
    delegate.aggregate({
      where: {
        organizationId,
        quantity: { gt: 0 },
        expiryDate: { gte: now, lte: horizon },
      },
      _count: { _all: true },
      _sum: { quantity: true },
    }),
  ]);
  return {
    tool: 'expiring_lots',
    available: true,
    data: {
      expiredLots: expired._count._all,
      expiredUnits: expired._sum.quantity ?? 0,
      expiringWithin30dLots: soon._count._all,
      expiringWithin30dUnits: soon._sum.quantity ?? 0,
      lots: lots.map((lot) => ({
        productName: lot.product.name,
        sku: lot.product.sku,
        lotNumber: lot.lotNumber,
        warehouse: lot.warehouse.name,
        quantity: lot.quantity,
        expiryDate: lot.expiryDate
          ? new Date(lot.expiryDate).toISOString().slice(0, 10)
          : null,
        daysLeft: lot.expiryDate
          ? Math.floor((new Date(lot.expiryDate).getTime() - now.getTime()) / DAY_MS)
          : null,
      })),
    },
    figures: [
      figure(lang, 'expiredLots', expired._count._all, 'count'),
      figure(lang, 'expiringSoonUnits', soon._sum.quantity ?? 0, 'units'),
    ],
  };
}

export async function dormantProducts(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const [products, sold] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId, archivedAt: null, stock: { gt: 0 } },
      select: {
        id: true,
        name: true,
        sku: true,
        stock: true,
        costPrice: true,
        unitPrice: true,
      },
      take: 1000,
    }),
    prisma.salesOrderItem.groupBy({
      by: ['productId'],
      where: {
        order: {
          organizationId,
          status: 'CONFIRMED',
          createdAt: { gte: since, lte: now },
        },
      },
      _sum: { quantity: true },
    }),
  ]);
  const soldIds = new Set(sold.map((s) => s.productId));
  const dormant = products
    .filter((p) => !soldIds.has(p.id))
    .map((p) => ({
      name: p.name,
      sku: p.sku,
      stock: p.stock,
      valueAtCost: roundMoney(p.stock * moneyNumber(p.costPrice)),
      valueAtPrice: roundMoney(p.stock * moneyNumber(p.unitPrice)),
    }))
    .sort((a, b) => b.valueAtCost - a.valueAtCost);
  const totalValueAtCost = roundMoney(
    dormant.reduce((sum, p) => sum + p.valueAtCost, 0),
  );
  return {
    tool: 'dormant_products',
    available: true,
    data: {
      dormantCount: dormant.length,
      noSaleSinceDays: 90,
      totalValueAtCost,
      products: dormant.slice(0, 10),
    },
    figures: [
      figure(lang, 'dormantCount', dormant.length, 'count'),
      figure(lang, 'dormantValueAtCost', totalValueAtCost, 'MAD'),
    ],
    note: 'Dormant = in stock with no confirmed sale in the last 90 days.',
  };
}
