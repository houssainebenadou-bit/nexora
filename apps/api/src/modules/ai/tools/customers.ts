/** Customer debts, top customers and overdue invoices tools. (split from ai-tools.ts) */
import { roundMoney } from '../../common/common';
import { DAY_MS, ToolContext, cents, figure, fromCents, makeCustomerPseudonymizer, returnCreditsByInvoice } from '../shared';
import { AiToolResult } from '../types';

export async function customerDebts(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const invoices = await prisma.invoice.findMany({
    where: { organizationId, status: 'ISSUED' },
    select: {
      id: true,
      number: true,
      totalTtc: true,
      dueDate: true,
      issuedAt: true,
      order: { select: { customerId: true, customerName: true } },
    },
    orderBy: { dueDate: 'asc' },
    take: 1000,
  });
  const credits = await returnCreditsByInvoice(ctx, invoices.map((i) => i.id));
  const byCustomer = new Map<
    string,
    {
      customerId: string;
      customerName: string;
      netDebtCents: number;
      grossDebtCents: number;
      returnCreditsCents: number;
      invoiceCount: number;
      overdueCount: number;
      overdueCents: number;
      oldestDueDate: string;
    }
  >();
  let totalNetCents = 0;
  let totalOverdueCents = 0;
  for (const invoice of invoices) {
    const gross = cents(invoice.totalTtc);
    const credit = Math.min(credits.get(invoice.id) ?? 0, gross);
    const net = gross - credit;
    if (net <= 0) continue;
    const overdue = new Date(invoice.dueDate).getTime() < now.getTime();
    totalNetCents += net;
    if (overdue) totalOverdueCents += net;
    const key = invoice.order.customerId;
    const entry = byCustomer.get(key) ?? {
      customerId: key,
      customerName: invoice.order.customerName,
      netDebtCents: 0,
      grossDebtCents: 0,
      returnCreditsCents: 0,
      invoiceCount: 0,
      overdueCount: 0,
      overdueCents: 0,
      oldestDueDate: new Date(invoice.dueDate).toISOString(),
    };
    entry.netDebtCents += net;
    entry.grossDebtCents += gross;
    entry.returnCreditsCents += credit;
    entry.invoiceCount += 1;
    if (overdue) {
      entry.overdueCount += 1;
      entry.overdueCents += net;
    }
    if (new Date(invoice.dueDate).toISOString() < entry.oldestDueDate) {
      entry.oldestDueDate = new Date(invoice.dueDate).toISOString();
    }
    byCustomer.set(key, entry);
  }
  const pseudonym = makeCustomerPseudonymizer();
  const customers = [...byCustomer.values()]
    .sort((a, b) => b.netDebtCents - a.netDebtCents)
    .slice(0, 10)
    .map((c) => ({
      // Pseudonym only: real customer names never reach the provider.
      customerName: pseudonym(c.customerName),
      netDebt: fromCents(c.netDebtCents),
      grossDebt: fromCents(c.grossDebtCents),
      returnCredits: fromCents(c.returnCreditsCents),
      unpaidInvoices: c.invoiceCount,
      overdueInvoices: c.overdueCount,
      overdueAmount: fromCents(c.overdueCents),
      oldestDueDate: c.oldestDueDate,
    }));
  return {
    tool: 'customer_debts',
    available: true,
    data: {
      totalNetDebt: fromCents(totalNetCents),
      totalOverdueAmount: fromCents(totalOverdueCents),
      customersWithDebt: byCustomer.size,
      truncated: invoices.length >= 1000,
      customers,
    },
    figures: [
      figure(lang, 'totalNetDebt', fromCents(totalNetCents), 'MAD'),
      figure(lang, 'customersWithDebt', byCustomer.size, 'count'),
      figure(lang, 'overdueAmount', fromCents(totalOverdueCents), 'MAD'),
    ],
    note: 'Net debt = unpaid issued invoices minus confirmed return credits linked to those invoices.',
  };
}

export async function topCustomers(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const where = {
    organizationId,
    status: 'CONFIRMED' as const,
    createdAt: { gte: from, lte: now },
  };
  const [grouped, total] = await Promise.all([
    prisma.salesOrder.groupBy({
      by: ['customerId', 'customerName'],
      where,
      _sum: { total: true },
      _count: { _all: true },
      orderBy: { _sum: { total: 'desc' } },
      take: 10,
    }),
    prisma.salesOrder.aggregate({ where, _sum: { total: true } }),
  ]);
  const totalCents = cents(total._sum.total ?? 0);
  const pseudonym = makeCustomerPseudonymizer();
  const customers = grouped.map((g) => {
    const revenueCents = cents(g._sum.total ?? 0);
    return {
      customerName: pseudonym(g.customerName),
      orders: g._count._all,
      revenue: fromCents(revenueCents),
      sharePct:
        totalCents > 0 ? roundMoney((revenueCents / totalCents) * 100) : 0,
    };
  });
  return {
    tool: 'top_customers',
    available: true,
    data: { periodDays, totalRevenue: fromCents(totalCents), customers },
    figures: [
      figure(
        lang,
        'topCustomersRevenue',
        roundMoney(customers.reduce((s, c) => s + c.revenue, 0)),
        'MAD',
      ),
    ],
  };
}

export async function overdueInvoices(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const invoices = await prisma.invoice.findMany({
    where: { organizationId, status: 'ISSUED', dueDate: { lt: now } },
    select: {
      id: true,
      number: true,
      totalTtc: true,
      dueDate: true,
      order: { select: { customerName: true } },
    },
    orderBy: { dueDate: 'asc' },
    take: 1000,
  });
  const credits = await returnCreditsByInvoice(ctx, invoices.map((i) => i.id));
  let netCents = 0;
  const pseudonym = makeCustomerPseudonymizer();
  const list = invoices
    .map((invoice) => {
      const gross = cents(invoice.totalTtc);
      const net = Math.max(gross - (credits.get(invoice.id) ?? 0), 0);
      netCents += net;
      return {
        number: invoice.number,
        customerName: pseudonym(invoice.order.customerName),
        amountTtc: fromCents(gross),
        netAmount: fromCents(net),
        dueDate: new Date(invoice.dueDate).toISOString(),
        daysOverdue: Math.floor(
          (now.getTime() - new Date(invoice.dueDate).getTime()) / DAY_MS,
        ),
      };
    })
    .filter((i) => i.netAmount > 0);
  return {
    tool: 'overdue_invoices',
    available: true,
    data: {
      overdueCount: list.length,
      overdueNetAmount: fromCents(netCents),
      truncated: invoices.length >= 1000,
      invoices: list.slice(0, 10),
    },
    figures: [
      figure(lang, 'overdueCount', list.length, 'count'),
      figure(lang, 'overdueAmount', fromCents(netCents), 'MAD'),
    ],
    note: 'Net amount deducts confirmed return credits linked to each invoice.',
  };
}
