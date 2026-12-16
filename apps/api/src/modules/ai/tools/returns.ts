/** Customer-returns summary tool. (split from ai-tools.ts) */
import { moneyNumber, roundMoney } from '../../common/common';
import { ReturnDelegate, ToolContext, cents, figure, fromCents, optionalDelegate } from '../shared';
import { AiToolResult } from '../types';

export async function returnsSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const delegate = optionalDelegate<ReturnDelegate>(prisma, 'customerReturn');
  if (!delegate) {
    return {
      tool: 'returns_summary',
      available: false,
      figures: [],
      note: 'Customer returns are not available in this deployment yet.',
    };
  }
  const itemDelegate = optionalDelegate<{
    groupBy: (args: unknown) => Promise<Record<string, unknown>[]>;
  }>(prisma, 'customerReturnItem');
  const returnWhere = {
    organizationId,
    status: 'CONFIRMED',
    confirmedAt: { gte: from, lte: now },
  };
  const [aggregate, byCondition, topProducts, sales] = await Promise.all([
    delegate.aggregate({
      where: returnWhere,
      _count: { _all: true },
      _sum: { subtotalHt: true, totalTva: true, totalTtc: true },
    }),
    itemDelegate
      ? itemDelegate
          .groupBy({
            by: ['condition'],
            where: { customerReturn: returnWhere },
            _sum: { quantity: true, lineTtc: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    itemDelegate
      ? itemDelegate
          .groupBy({
            by: ['productId', 'productName', 'sku'],
            where: { customerReturn: returnWhere },
            _sum: { quantity: true, lineTtc: true },
            orderBy: { _sum: { quantity: 'desc' } },
            take: 5,
          })
          .catch(() => [])
      : Promise.resolve([]),
    prisma.salesOrder.aggregate({
      where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      _sum: { total: true },
    }),
  ]);
  const creditHtCents = cents(aggregate._sum.subtotalHt ?? 0);
  const salesCents = cents(sales._sum.total ?? 0);
  const returnRatePct =
    salesCents > 0 ? roundMoney((creditHtCents / salesCents) * 100) : null;
  const groupSum = (row: Record<string, unknown>) =>
    (row._sum ?? {}) as { quantity?: number | null; lineTtc?: unknown };
  return {
    tool: 'returns_summary',
    available: true,
    data: {
      periodDays,
      returnsCount: aggregate._count._all,
      creditHt: fromCents(creditHtCents),
      creditTva: moneyNumber(aggregate._sum.totalTva ?? 0),
      creditTtc: moneyNumber(aggregate._sum.totalTtc ?? 0),
      salesRevenue: fromCents(salesCents),
      returnRatePct,
      byCondition: (byCondition as Record<string, unknown>[]).map((row) => ({
        condition: row.condition,
        quantity: groupSum(row).quantity ?? 0,
        creditTtc: moneyNumber(groupSum(row).lineTtc ?? 0),
      })),
      topReturnedProducts: (topProducts as Record<string, unknown>[]).map((row) => ({
        name: row.productName,
        sku: row.sku,
        quantityReturned: groupSum(row).quantity ?? 0,
        creditTtc: moneyNumber(groupSum(row).lineTtc ?? 0),
      })),
    },
    figures: [
      figure(lang, 'returnsCount', aggregate._count._all, 'count'),
      figure(lang, 'returnsCreditTtc', moneyNumber(aggregate._sum.totalTtc ?? 0), 'MAD'),
      ...(returnRatePct !== null
        ? [figure(lang, 'returnRatePct', returnRatePct, '%')]
        : []),
    ],
    note: 'returnRatePct = return credits HT / confirmed sales revenue of the same period.',
  };
}
