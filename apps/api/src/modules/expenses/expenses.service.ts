import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, moneyNumber, moneyString, roundMoney } from '../common/common';
import {
  CreateExpenseDto,
  EXPENSE_CATEGORIES,
  ExpenseCategory,
  ListExpensesDto,
  TreasurySummaryDto,
  UpdateExpenseDto,
} from './expenses.dto';

/** Serialise an expense; amount is a 2-decimal string. */
export function expenseView(expense: Record<string, unknown>) {
  const supplier = expense.supplier as { id: string; name: string } | null | undefined;
  return {
    id: expense.id,
    organizationId: expense.organizationId,
    category: expense.category,
    label: expense.label,
    amount: moneyString(expense.amount),
    date: expense.date,
    paymentMethod: expense.paymentMethod ?? 'CASH',
    supplierId: expense.supplierId ?? null,
    supplierName: supplier?.name ?? null,
    note: expense.note ?? null,
    createdById: expense.createdById,
    createdAt: expense.createdAt,
    updatedAt: expense.updatedAt ?? expense.createdAt,
  };
}

const EXPENSE_INCLUDE = {
  supplier: { select: { id: true, name: true } },
} as const;

const cents = (value: unknown) => Math.round(moneyNumber(value) * 100);
const fromCents = (value: number) => roundMoney(value / 100);

/**
 * A date-only `to` (YYYY-MM-DD, what the web date inputs send) means
 * "through the end of that day", not midnight at its start — otherwise
 * expenses timestamped during that day are silently excluded.
 * Full datetimes are taken as given.
 */
export function parsePeriodEnd(value: string): Date {
  const date = new Date(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(date.getTime())) {
    date.setUTCHours(23, 59, 59, 999);
  }
  return date;
}

/**
 * Expenses (charges) and the treasury summary.
 *
 * Treasury definitions (period = [from, to], both ends inclusive):
 *   invoicedRevenue      Σ subtotalHt of non-cancelled invoices
 *                        issued in the period (HT, TVA excluded)
 *   paidRevenue          Σ totalTtc of invoices paid in the period
 *                        (cash actually received, TVA included)
 *   unpaidReceivables    Σ totalTtc of ISSUED invoices issued up to
 *                        `to` (a balance at period end, not a flow)
 *   salesRevenue         Σ (lineTotal − discountTotal) of CONFIRMED
 *                        orders created in the period (HT, net of
 *                        promo/customer discount, margin-report
 *                        basis; lineTotal alone is pre-discount)
 *   cogs                 Σ quantity × costPrice snapshot of those
 *                        orders
 *   grossMargin          salesRevenue − cogs
 *   expensesTotal        Σ expenses dated in the period
 *   netProfit            grossMargin − expensesTotal
 *   purchaseReceiptsValue Σ received purchase lines (PurchaseReceipt
 *                        ledger) received in the period
 *   customerReturns*     CONFIRMED customer returns confirmed in the
 *                        period (credit notes): salesRevenue falls by
 *                        their HT, cogs falls only by the resellable
 *                        cost recovered (damaged cost stays), and
 *                        invoicedRevenue falls by their HT when the
 *                        order is invoiced. Each return's TTC then
 *                        settles exactly once: against unpaid
 *                        receivables when its invoice is still ISSUED
 *                        (balance at `to`, returns confirmed up to
 *                        `to`), otherwise as a cash refund
 *                        (customerRefunds) deducted in
 *                        cashPositionEstimate / daily cashFlow.
 *   cashPositionEstimate paidRevenue − expensesTotal
 *                        − purchaseReceiptsValue − customerRefunds.
 *                        This is a period
 *                        cash-flow estimate, NOT a bank balance: it
 *                        ignores the opening balance, TVA still owed
 *                        on paid TTC amounts, and supplier payment
 *                        terms (receipts are treated as paid on
 *                        receipt).
 * All amounts are plain numbers rounded to 2 decimals (chart-ready,
 * like the margin report); computation is integer cents.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  private async assertSupplierInOrg(tx: TenantTx, organizationId: string, supplierId: string) {
    const supplier = await tx.supplier.findFirst({
      where: { id: supplierId, organizationId },
      select: { id: true },
    });
    if (!supplier) throw new NotFoundException('Supplier not found.');
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const expense = await tx.expense.findFirst({
      where: { id, organizationId },
      include: EXPENSE_INCLUDE,
    });
    if (!expense) throw new NotFoundException('Expense not found.');
    return expense;
  }

  async list(organizationId: string, query: ListExpensesDto) {
    const page = Math.max(1, Math.floor(query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 50) || 50));
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? parsePeriodEnd(query.to) : undefined;
    if (from && Number.isNaN(from.getTime())) {
      throw new BadRequestException('from is not a valid date.');
    }
    if (to && Number.isNaN(to.getTime())) {
      throw new BadRequestException('to is not a valid date.');
    }
    if (from && to && from > to) {
      throw new BadRequestException('from must be before to.');
    }
    const where = {
      organizationId,
      ...(query.category ? { category: query.category } : {}),
      ...(from || to
        ? {
            date: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    };
    const [items, total] =
      await this.prisma.withOrganization(organizationId, (tx) =>
        Promise.all([
          tx.expense.findMany({
            where,
            include: EXPENSE_INCLUDE,
            orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          tx.expense.count({ where }),
        ]),
      );
    return {
      items: items.map((e) => expenseView(e as never)),
      total,
      page,
      pageSize,
    };
  }

  async create(auth: AuthContext, dto: CreateExpenseDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      if (dto.supplierId) {
        await this.assertSupplierInOrg(tx, auth.organizationId, dto.supplierId);
      }
      const date = new Date(dto.date);
      if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('date is not a valid date.');
      }
      const expense = await tx.expense.create({
        data: {
          organizationId: auth.organizationId,
          category: dto.category,
          label: dto.label,
          amount: dto.amount.toFixed(2),
          date,
          paymentMethod: dto.paymentMethod ?? 'CASH',
          supplierId: dto.supplierId ?? null,
          note: dto.note ?? null,
          createdById: auth.userId,
        },
        include: EXPENSE_INCLUDE,
      });
      await this.audit.recordFor(auth, auth.organizationId, 'expense.create', 'expense', expense.id, {
        category: dto.category,
        amount: moneyString(expense.amount),
      },
        tx,
      );
      return expenseView(expense as never);
    });
  }

  async update(auth: AuthContext, id: string, dto: UpdateExpenseDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      await this.findInOrg(tx, auth.organizationId, id);
      if (dto.supplierId) {
        await this.assertSupplierInOrg(tx, auth.organizationId, dto.supplierId);
      }
      const data: Record<string, unknown> = {};
      if (dto.category !== undefined) data.category = dto.category;
      if (dto.label !== undefined) data.label = dto.label;
      if (dto.amount !== undefined) data.amount = dto.amount.toFixed(2);
      if (dto.date !== undefined) {
        const date = new Date(dto.date);
        if (Number.isNaN(date.getTime())) {
          throw new BadRequestException('date is not a valid date.');
        }
        data.date = date;
      }
      if (dto.paymentMethod !== undefined) data.paymentMethod = dto.paymentMethod;
      if (dto.supplierId !== undefined) data.supplierId = dto.supplierId;
      if (dto.note !== undefined) data.note = dto.note;
      const expense = await tx.expense.update({
        where: { id },
        data,
        include: EXPENSE_INCLUDE,
      });
      await this.audit.recordFor(auth, auth.organizationId, 'expense.update', 'expense', id, {
        fields: Object.keys(data),
      },
        tx,
      );
      return expenseView(expense as never);
    });
  }

  async remove(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, auth.organizationId, id);
      await tx.expense.deleteMany({
        where: { id, organizationId: auth.organizationId },
      });
      await this.audit.recordFor(auth, auth.organizationId, 'expense.delete', 'expense', id, {
        category: existing.category,
        amount: moneyString(existing.amount),
      },
        tx,
      );
      return { ...expenseView(existing as never), deleted: true };
    });
  }

  async treasurySummary(organizationId: string, query: TreasurySummaryDto) {
    let from: Date;
    let to: Date;
    if (query.from || query.to) {
      if (!query.from || !query.to) {
        throw new BadRequestException('from and to must be given together.');
      }
      from = new Date(query.from);
      to = parsePeriodEnd(query.to);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
        throw new BadRequestException('from/to are not valid dates.');
      }
    } else {
      const days = Number(query.days ?? '30');
      to = new Date();
      from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
    }
    if (from >= to) {
      throw new BadRequestException('from must be before to.');
    }
    if (to.getTime() - from.getTime() > 366 * 24 * 60 * 60 * 1000) {
      throw new BadRequestException('Period cannot exceed 366 days.');
    }
    const inPeriod = (value: Date | string | null | undefined) => {
      if (!value) return false;
      const t = new Date(value).getTime();
      return t >= from.getTime() && t <= to.getTime();
    };

    const [invoices, orders, expenses, receipts, customerReturns] =
      await this.prisma.withOrganization(organizationId, (tx) =>
        Promise.all([
          tx.invoice.findMany({
            where: {
              organizationId,
              status: { not: 'CANCELLED' },
              issuedAt: { lte: to },
            },
            select: {
              orderId: true,
              status: true,
              issuedAt: true,
              paidAt: true,
              subtotalHt: true,
              totalTtc: true,
            },
          }),
          tx.salesOrder.findMany({
            where: {
              organizationId,
              status: 'CONFIRMED',
              createdAt: { gte: from, lte: to },
            },
            include: {
              items: { select: { quantity: true, costPrice: true, lineTotal: true } },
            },
          }),
          tx.expense.findMany({
            where: { organizationId, date: { gte: from, lte: to } },
            select: { category: true, amount: true, date: true },
          }),
          typeof tx.purchaseReceipt?.findMany === 'function'
            ? tx.purchaseReceipt.findMany({
                where: { organizationId, createdAt: { gte: from, lte: to } },
                select: { total: true, createdAt: true },
              })
            : Promise.resolve([]),
          typeof tx.customerReturn?.findMany === 'function'
            ? tx.customerReturn.findMany({
                where: {
                  organizationId,
                  status: 'CONFIRMED',
                  confirmedAt: { lte: to },
                },
                select: {
                  orderId: true,
                  confirmedAt: true,
                  subtotalHt: true,
                  totalTtc: true,
                  items: {
                    select: { condition: true, quantity: true, costPrice: true },
                  },
                },
              })
            : Promise.resolve([]),
        ]),
      );

    // Zero-filled UTC day buckets across the period.
    interface DayBucket {
      invoicedCents: number;
      paidCents: number;
      salesCents: number;
      cogsCents: number;
      expensesCents: number;
      receiptsCents: number;
      returnsHtCents: number;
      returnsTtcCents: number;
      refundsCents: number;
    }
    const newDay = (): DayBucket => ({
      invoicedCents: 0,
      paidCents: 0,
      salesCents: 0,
      cogsCents: 0,
      expensesCents: 0,
      receiptsCents: 0,
      returnsHtCents: 0,
      returnsTtcCents: 0,
      refundsCents: 0,
    });
    const byDayMap = new Map<string, DayBucket>();
    const firstDay = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
    const lastDay = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
    for (let t = firstDay; t <= lastDay; t += 86_400_000) {
      byDayMap.set(new Date(t).toISOString().slice(0, 10), newDay());
    }
    const dayOf = (value: Date | string) => {
      const key = new Date(value).toISOString().slice(0, 10);
      let bucket = byDayMap.get(key);
      if (!bucket) {
        bucket = newDay();
        byDayMap.set(key, bucket);
      }
      return bucket;
    };

    let invoicedCents = 0;
    let paidCents = 0;
    let receivablesCents = 0;
    const invoiceByOrder = new Map<string, (typeof invoices)[number]>();
    for (const invoice of invoices) {
      if (invoice.orderId && !invoiceByOrder.has(invoice.orderId)) {
        invoiceByOrder.set(invoice.orderId, invoice);
      }
      if (invoice.status === 'ISSUED') {
        receivablesCents += cents(invoice.totalTtc);
      }
      if (inPeriod(invoice.issuedAt)) {
        invoicedCents += cents(invoice.subtotalHt);
        dayOf(invoice.issuedAt).invoicedCents += cents(invoice.subtotalHt);
      }
      if (invoice.paidAt && inPeriod(invoice.paidAt)) {
        paidCents += cents(invoice.totalTtc);
        dayOf(invoice.paidAt).paidCents += cents(invoice.totalTtc);
      }
    }

    let salesCents = 0;
    let cogsCents = 0;
    for (const order of orders) {
      const bucket = dayOf(order.createdAt);
      let orderGrossCents = 0;
      for (const item of order.items) {
        orderGrossCents += cents(item.lineTotal);
        const cost = cents(item.costPrice ?? 0) * item.quantity;
        cogsCents += cost;
        bucket.cogsCents += cost;
      }
      // Net of the order HT discount (capped at line gross, as
      // invoicing/returns cap it); return credits below are already
      // discounted, so they net symmetrically against this.
      const discountCents = Math.min(
        orderGrossCents,
        Math.max(
          0,
          cents((order as { discountTotal?: unknown }).discountTotal ?? 0),
        ),
      );
      const revenue = orderGrossCents - discountCents;
      salesCents += revenue;
      bucket.salesCents += revenue;
    }

    const byCategoryCents = new Map<ExpenseCategory, number>(
      EXPENSE_CATEGORIES.map((category) => [category, 0]),
    );
    let expensesCents = 0;
    for (const expense of expenses) {
      const amount = cents(expense.amount);
      expensesCents += amount;
      const category = expense.category as ExpenseCategory;
      byCategoryCents.set(category, (byCategoryCents.get(category) ?? 0) + amount);
      dayOf(expense.date).expensesCents += amount;
    }

    let receiptsCents = 0;
    for (const receipt of receipts as { total: unknown; createdAt: Date }[]) {
      const amount = cents(receipt.total);
      receiptsCents += amount;
      dayOf(receipt.createdAt).receiptsCents += amount;
    }

    // Customer returns: see the definitions in the class doc. Sales/
    // cogs/invoiced/cash effects land in the confirmation period;
    // the receivables balance nets every credit confirmed by `to`.
    let returnsHtCents = 0;
    let returnsTtcCents = 0;
    let returnsCostRecoveredCents = 0;
    let refundsCents = 0;
    let returnsCount = 0;
    const creditsByOrder = new Map<string, number>();
    for (const ret of customerReturns) {
      creditsByOrder.set(
        ret.orderId,
        (creditsByOrder.get(ret.orderId) ?? 0) + cents(ret.totalTtc),
      );
      if (!inPeriod(ret.confirmedAt)) continue;
      returnsCount += 1;
      const ht = cents(ret.subtotalHt);
      const ttc = cents(ret.totalTtc);
      const costRecovered = (ret.items ?? []).reduce(
        (sum, item) =>
          item.condition === 'DAMAGED'
            ? sum
            : sum + cents(item.costPrice ?? 0) * item.quantity,
        0,
      );
      returnsHtCents += ht;
      returnsTtcCents += ttc;
      returnsCostRecoveredCents += costRecovered;
      salesCents -= ht;
      cogsCents -= costRecovered;
      const bucket = dayOf(ret.confirmedAt);
      bucket.salesCents -= ht;
      bucket.cogsCents -= costRecovered;
      bucket.returnsHtCents += ht;
      bucket.returnsTtcCents += ttc;
      const invoice = invoiceByOrder.get(ret.orderId);
      if (invoice) {
        invoicedCents -= ht;
        bucket.invoicedCents -= ht;
      }
      if (!invoice || invoice.status === 'PAID') {
        refundsCents += ttc;
        bucket.refundsCents += ttc;
      }
    }
    for (const invoice of invoices) {
      if (invoice.status === 'ISSUED' && invoice.orderId) {
        receivablesCents -= Math.min(
          cents(invoice.totalTtc),
          creditsByOrder.get(invoice.orderId) ?? 0,
        );
      }
    }

    const grossMarginCents = salesCents - cogsCents;
    return {
      period: { from: from.toISOString(), to: to.toISOString() },
      invoicedRevenue: fromCents(invoicedCents),
      paidRevenue: fromCents(paidCents),
      unpaidReceivables: fromCents(receivablesCents),
      salesRevenue: fromCents(salesCents),
      cogs: fromCents(cogsCents),
      grossMargin: fromCents(grossMarginCents),
      expensesTotal: fromCents(expensesCents),
      expensesByCategory: EXPENSE_CATEGORIES.map((category) => ({
        category,
        amount: fromCents(byCategoryCents.get(category) ?? 0),
      })),
      netProfit: fromCents(grossMarginCents - expensesCents),
      purchaseReceiptsValue: fromCents(receiptsCents),
      customerReturnsCount: returnsCount,
      customerReturnsHt: fromCents(returnsHtCents),
      customerReturnsTtc: fromCents(returnsTtcCents),
      customerReturnsCostRecovered: fromCents(returnsCostRecoveredCents),
      customerRefunds: fromCents(refundsCents),
      cashPositionEstimate: fromCents(
        paidCents - expensesCents - receiptsCents - refundsCents,
      ),
      byDay: [...byDayMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, b]) => ({
          date,
          invoicedRevenue: fromCents(b.invoicedCents),
          paidRevenue: fromCents(b.paidCents),
          salesRevenue: fromCents(b.salesCents),
          cogs: fromCents(b.cogsCents),
          grossMargin: fromCents(b.salesCents - b.cogsCents),
          expenses: fromCents(b.expensesCents),
          purchaseReceipts: fromCents(b.receiptsCents),
          customerReturnsHt: fromCents(b.returnsHtCents),
          customerReturnsTtc: fromCents(b.returnsTtcCents),
          customerRefunds: fromCents(b.refundsCents),
          cashFlow: fromCents(
            b.paidCents - b.expensesCents - b.receiptsCents - b.refundsCents,
          ),
        })),
    };
  }
}
