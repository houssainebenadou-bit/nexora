/** Treasury summary tool. (split from ai-tools.ts) */
import { moneyNumber } from '../../common/common';
import { ReturnDelegate, ToolContext, cappedDiscountCents, cents, figure, fromCents, optionalDelegate } from '../shared';
import { AiToolResult } from '../types';

export async function treasurySummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const inPeriod = (value: Date | string | null | undefined) => {
    if (!value) return false;
    const t = new Date(value).getTime();
    return t >= from.getTime() && t <= now.getTime();
  };
  const receiptDelegate = optionalDelegate<{
    findMany: (args: unknown) => Promise<{ total: unknown }[]>;
  }>(prisma, 'purchaseReceipt');
  const returnDelegate = optionalDelegate<ReturnDelegate>(prisma, 'customerReturn');
  const [invoices, orders, expenses, receipts, returns] = await Promise.all([
    prisma.invoice.findMany({
      where: { organizationId, status: { not: 'CANCELLED' }, issuedAt: { lte: now } },
      select: { status: true, issuedAt: true, paidAt: true, dueDate: true, subtotalHt: true, totalTtc: true },
      orderBy: { issuedAt: 'desc' },
      take: 5000,
    }),
    prisma.salesOrder.findMany({
      where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      select: {
        discountTotal: true,
        items: { select: { quantity: true, costPrice: true, lineTotal: true } },
      },
      take: 2000,
    }),
    prisma.expense.findMany({
      where: { organizationId, date: { gte: from, lte: now } },
      select: { category: true, amount: true },
      take: 2000,
    }),
    receiptDelegate
      ? receiptDelegate
          .findMany({
            where: { organizationId, createdAt: { gte: from, lte: now } },
            select: { total: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    returnDelegate
      ? returnDelegate
          .aggregate({
            where: {
              organizationId,
              status: 'CONFIRMED',
              confirmedAt: { gte: from, lte: now },
            },
            _count: { _all: true },
            _sum: { subtotalHt: true, totalTva: true, totalTtc: true },
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  // Same definitions as ExpensesService.treasurySummary.
  let invoicedCents = 0;
  let paidCents = 0;
  let receivablesCents = 0;
  let overdueCents = 0;
  let overdueCount = 0;
  for (const invoice of invoices) {
    if (invoice.status === 'ISSUED') {
      receivablesCents += cents(invoice.totalTtc);
      if (new Date(invoice.dueDate).getTime() < now.getTime()) {
        overdueCents += cents(invoice.totalTtc);
        overdueCount += 1;
      }
    }
    if (inPeriod(invoice.issuedAt)) invoicedCents += cents(invoice.subtotalHt);
    if (invoice.paidAt && inPeriod(invoice.paidAt)) paidCents += cents(invoice.totalTtc);
  }
  let salesCents = 0;
  let cogsCents = 0;
  for (const order of orders) {
    // Sales revenue net of the order discount (lineTotal is
    // pre-discount), same definition as ExpensesService treasury.
    let orderGrossCents = 0;
    for (const item of order.items) {
      orderGrossCents += cents(item.lineTotal);
      cogsCents += cents(item.costPrice ?? 0) * item.quantity;
    }
    salesCents +=
      orderGrossCents - cappedDiscountCents(orderGrossCents, order.discountTotal);
  }
  const byCategory = new Map<string, number>();
  let expensesCents = 0;
  for (const expense of expenses) {
    expensesCents += cents(expense.amount);
    byCategory.set(
      expense.category,
      (byCategory.get(expense.category) ?? 0) + cents(expense.amount),
    );
  }
  const receiptsCents = receipts.reduce((sum, r) => sum + cents(r.total), 0);
  const grossMarginCents = salesCents - cogsCents;
  const cashCents = paidCents - expensesCents - receiptsCents;
  return {
    tool: 'treasury_summary',
    available: true,
    data: {
      periodDays,
      invoicedRevenueHt: fromCents(invoicedCents),
      paidRevenueTtc: fromCents(paidCents),
      unpaidReceivables: fromCents(receivablesCents),
      overdueReceivables: fromCents(overdueCents),
      overdueInvoiceCount: overdueCount,
      salesRevenue: fromCents(salesCents),
      cogs: fromCents(cogsCents),
      grossMargin: fromCents(grossMarginCents),
      expensesTotal: fromCents(expensesCents),
      expensesByCategory: [...byCategory.entries()]
        .map(([category, amount]) => ({ category, amount: fromCents(amount) }))
        .sort((a, b) => b.amount - a.amount),
      netProfit: fromCents(grossMarginCents - expensesCents),
      purchaseReceiptsValue: fromCents(receiptsCents),
      cashPositionEstimate: fromCents(cashCents),
      returnsCreditTtc: returns ? moneyNumber(returns._sum.totalTtc ?? 0) : null,
      returnsCount: returns ? returns._count._all : null,
    },
    figures: [
      figure(lang, 'cashPositionEstimate', fromCents(cashCents), 'MAD'),
      figure(lang, 'paidRevenue', fromCents(paidCents), 'MAD'),
      figure(lang, 'expensesTotal', fromCents(expensesCents), 'MAD'),
      figure(lang, 'unpaidReceivables', fromCents(receivablesCents), 'MAD'),
      figure(lang, 'netProfit', fromCents(grossMarginCents - expensesCents), 'MAD'),
    ],
    note:
      'cashPositionEstimate is a period cash-flow estimate (paid invoices - expenses - purchase receipts), not a bank balance. ' +
      'returnsCreditTtc is reported separately and is not deducted from the cash estimate.',
  };
}
