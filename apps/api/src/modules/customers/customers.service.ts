import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  canSeeFinance,
  moneyNumber,
  moneyString,
  Role,
} from '../common/common';
import {
  CreateCustomerDto,
  UpdateCustomerDto,
  UpdateCustomerNotesDto,
} from './customers.dto';
import { allocateProportionalCents } from '../promos/promos.service';

const centsOf = (value: unknown) => Math.round(moneyNumber(value) * 100);
const moneyOfCents = (cents: number) => (cents / 100).toFixed(2);

/** Empty/whitespace notes are stored as null (cleared). */
function normalizeNotes(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  /**
   * Attach orderCount / totalSpent (CONFIRMED orders only).
   * VIEWER redaction: contact data (email/phone/address), internal
   * notes, standing discount and spend totals are sensitive customer
   * data — nulled/zeroed here so every list-shaped response that
   * flows through withStats is covered. Mutations are MEMBER+/ADMIN+
   * and pass no role (figures kept).
   */
  private async withStats<T extends { id: string }>(
    tx: TenantTx,
    organizationId: string,
    customers: T[],
    role?: Role,
  ) {
    if (customers.length === 0) return [];
    const grouped = await tx.salesOrder.groupBy({
      by: ['customerId'],
      where: {
        organizationId,
        status: 'CONFIRMED',
        customerId: { in: customers.map((c) => c.id) },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
    const byCustomer = new Map(
      grouped.map((g) => [
        g.customerId,
        { orderCount: g._count._all, totalSpent: moneyNumber(g._sum.total ?? 0) },
      ]),
    );
    const redact = !canSeeFinance(role);
    return customers.map((customer) => ({
      ...customer,
      ...(redact
        ? { email: null, phone: null, address: null, notes: null }
        : {}),
      // Decimal -> 2dp string, like other money fields.
      discountPercent: redact
        ? null
        : moneyString(
            (customer as { discountPercent?: unknown }).discountPercent ?? 0,
          ),
      orderCount: byCustomer.get(customer.id)?.orderCount ?? 0,
      totalSpent: redact
        ? null
        : (byCustomer.get(customer.id)?.totalSpent ?? 0),
    }));
  }

  async list(organizationId: string, search?: string, includeArchived = false, role?: Role) {
    const term = search?.trim();
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const customers = await tx.customer.findMany({
        where: {
          organizationId,
          ...(includeArchived ? {} : { archivedAt: null }),
          ...(term
            ? {
                OR: [
                  { name: { contains: term, mode: 'insensitive' as const } },
                  { email: { contains: term, mode: 'insensitive' as const } },
                  { phone: { contains: term, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      return this.withStats(tx, organizationId, customers, role);
    });
  }

  async create(organizationId: string, dto: CreateCustomerDto, auth?: AuthContext) {
    // Standing pricing is a pricing decision: MEMBER may create the
    // customer but only ADMIN+ may attach a non-zero discount (the
    // update endpoint is already ADMIN+ via customers:update).
    if (
      (dto.discountPercent ?? 0) > 0 &&
      auth &&
      auth.role !== 'ADMIN' &&
      auth.role !== 'OWNER'
    ) {
      throw new ForbiddenException(
        `Your role (${auth.role}) does not allow setting a customer discount.`,
      );
    }
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const customer = await tx.customer.create({
        data: {
          organizationId,
          name: dto.name,
          email: dto.email ?? null,
          phone: dto.phone ?? null,
          address: dto.address ?? null,
          notes: normalizeNotes(dto.notes),
          discountPercent: moneyString(dto.discountPercent ?? 0),
        },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'customer.create',
        'customer',
        customer.id,
        {
          name: customer.name,
          discountPercent: moneyString(
            (customer as { discountPercent?: unknown }).discountPercent ?? 0,
          ),
        },
        tx,
      );
      return {
        ...customer,
        discountPercent: moneyString(
          (customer as { discountPercent?: unknown }).discountPercent ?? 0,
        ),
        orderCount: 0,
        totalSpent: 0,
      };
    });
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const customer = await tx.customer.findFirst({
      where: { id, organizationId },
    });
    if (!customer) throw new NotFoundException('Customer not found.');
    return customer;
  }

  async update(organizationId: string, id: string, dto: UpdateCustomerDto, auth?: AuthContext) {
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.notes !== undefined) data.notes = normalizeNotes(dto.notes);
    if (dto.discountPercent !== undefined) {
      data.discountPercent = moneyString(dto.discountPercent);
    }
    return this.prisma.withOrganization(organizationId, async (tx) => {
      await this.findInOrg(tx, organizationId, id);
      const customer = await tx.customer.update({
        where: { id },
        data,
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'customer.update',
        'customer',
        id,
        { fields: Object.keys(data) },
        tx,
      );
      const [withStats] = await this.withStats(tx, organizationId, [customer]);
      return withStats;
    });
  }

  /**
   * Replace the internal notes (MEMBER+, `customers:notes`). The audit
   * event records only the resulting length, never the content.
   * Null/empty clears. Cross-tenant ids are 404.
   */
  async updateNotes(
    organizationId: string,
    id: string,
    dto: UpdateCustomerNotesDto,
    auth?: AuthContext,
  ) {
    const notes = normalizeNotes(dto.notes);
    return this.prisma.withOrganization(organizationId, async (tx) => {
      await this.findInOrg(tx, organizationId, id);
      const customer = await tx.customer.update({
        where: { id },
        data: { notes },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'customer.notes_update',
        'customer',
        id,
        { notesLength: notes?.length ?? 0 },
        tx,
      );
      return {
        id: customer.id,
        notes: customer.notes ?? null,
        updatedAt: customer.updatedAt,
      };
    });
  }

  /**
   * Customer 360: profile + lifetime stats + recent orders/invoices/
   * returns + a merged timeline. Tenant-scoped; cross-tenant is 404.
   *
   * Money definitions (all integer cents, serialised as 2dp strings):
   * - Order totals are HT after discount (SalesOrder.total). An
   *   order's TTC is its active (non-CANCELLED) invoice totalTtc when
   *   invoiced, else computed per line on the DISCOUNTED line HT
   *   (order discount allocated largest-remainder, as invoicing) as
   *   lineHt + round(lineHt x taxRate%) at the
   *   product's CURRENT taxRate (the invoice/returns convention) —
   *   so uninvoiced TTC is an estimate until invoicing freezes it.
   * - ordersCount / totalSpentHt / totalSpentTtc / first/lastOrderAt /
   *   averageOrderTtc cover CONFIRMED orders only, gross of returns
   *   (returnsCreditTtc is reported separately so the UI can net).
   * - invoicedTtc = ISSUED+PAID invoices, gross of return credits;
   *   paidTtc = PAID invoices, gross. CANCELLED invoices excluded.
   * - Return credits are CONFIRMED returns grouped by orderId (the
   *   returns-service derived-credit convention: a credit applies to
   *   the order's active invoice even if the return predates it).
   *   outstandingTtc = sum over ISSUED invoices of
   *   max(0, totalTtc - credits for that order); excess credit on one
   *   invoice never offsets another. overdue* is the outstanding
   *   subset with dueDate < now and remaining > 0 (net of credits,
   *   unlike the dashboard's gross overdue aggregate).
   * - returnsCount / returnsCreditTtc cover CONFIRMED returns only.
   * Lists (max 50 each) and the timeline (max 100) include CANCELLED
   * rows with their status so history stays visible; stats above
   * exclude them as documented. Timeline entries are structured,
   * language-neutral data for the frontend to localise.
   */
  async get360(organizationId: string, id: string, role?: Role) {
    // Fetch inside the scoped transaction; the (pure) aggregation
    // below runs after it closes so the transaction stays short.
    const { customer, orders, invoices, returns, products } =
      await this.prisma.withOrganization(organizationId, async (tx) => {
        const customer = await this.findInOrg(tx, organizationId, id);
        const [orders, invoices, returns] = await Promise.all([
          tx.salesOrder.findMany({
            where: { organizationId, customerId: id },
            include: {
              items: {
                select: {
                  id: true,
                  productId: true,
                  quantity: true,
                  lineTotal: true,
                },
              },
            },
            orderBy: { createdAt: 'desc' },
          }),
          tx.invoice.findMany({
            where: { organizationId, order: { customerId: id } },
            orderBy: { issuedAt: 'desc' },
          }),
          tx.customerReturn.findMany({
            where: { organizationId, customerId: id },
            include: {
              invoice: { select: { id: true, number: true, status: true } },
            },
            orderBy: [{ confirmedAt: 'desc' }, { createdAt: 'desc' }],
          }),
        ]);
        const productIds = [
          ...new Set(orders.flatMap((o) => o.items.map((i) => i.productId))),
        ];
        const products =
          productIds.length > 0
            ? await tx.product.findMany({
                where: { organizationId, id: { in: productIds } },
                select: { id: true, taxRate: true },
              })
            : [];
        return { customer, orders, invoices, returns, products };
      });
    const taxRateByProduct = new Map(
      products.map((p) => [p.id, p.taxRate ?? 20]),
    );

    // Active invoice per order (invoices are issuedAt-desc, so the
    // first non-CANCELLED one wins).
    const activeInvoiceByOrder = new Map<string, (typeof invoices)[number]>();
    for (const invoice of invoices) {
      if (invoice.status === 'CANCELLED') continue;
      if (!activeInvoiceByOrder.has(invoice.orderId)) {
        activeInvoiceByOrder.set(invoice.orderId, invoice);
      }
    }
    const creditCentsByOrder = new Map<string, number>();
    for (const ret of returns) {
      if (ret.status !== 'CONFIRMED') continue;
      creditCentsByOrder.set(
        ret.orderId,
        (creditCentsByOrder.get(ret.orderId) ?? 0) + centsOf(ret.totalTtc),
      );
    }
    const orderTtcCents = (order: (typeof orders)[number]): number => {
      const invoice = activeInvoiceByOrder.get(order.id);
      if (invoice) return centsOf(invoice.totalTtc);
      // Uninvoiced estimate: allocate the order discount over lines
      // (same largest-remainder rule as invoicing) and charge TVA on
      // the discounted HT, so a discounted order is not overstated.
      const sortedItems = [...order.items].sort((a, b) =>
        String(a.id).localeCompare(String(b.id)),
      );
      const gross = sortedItems.map((item) => centsOf(item.lineTotal));
      const discountCents = Math.min(
        gross.reduce((sum, cents) => sum + cents, 0),
        Math.max(
          0,
          centsOf((order as { discountTotal?: unknown }).discountTotal ?? 0),
        ),
      );
      const allocation = allocateProportionalCents(gross, discountCents);
      return sortedItems.reduce((sum, item, index) => {
        const lineHtCents = gross[index] - allocation[index];
        const taxRate = taxRateByProduct.get(item.productId) ?? 20;
        return sum + lineHtCents + Math.round((lineHtCents * taxRate) / 100);
      }, 0);
    };

    const confirmedOrders = orders.filter((o) => o.status === 'CONFIRMED');
    const totalSpentHtCents = confirmedOrders.reduce(
      (sum, o) => sum + centsOf(o.total),
      0,
    );
    const totalSpentTtcCents = confirmedOrders.reduce(
      (sum, o) => sum + orderTtcCents(o),
      0,
    );
    const confirmedTimes = confirmedOrders.map((o) =>
      new Date(o.createdAt).getTime(),
    );

    let invoicedCents = 0;
    let paidCents = 0;
    let outstandingCents = 0;
    let overdueCents = 0;
    let overdueCount = 0;
    const now = Date.now();
    for (const invoice of invoices) {
      if (invoice.status === 'CANCELLED') continue;
      const totalCents = centsOf(invoice.totalTtc);
      invoicedCents += totalCents;
      if (invoice.status === 'PAID') {
        paidCents += totalCents;
      } else {
        const remainingCents = Math.max(
          0,
          totalCents - (creditCentsByOrder.get(invoice.orderId) ?? 0),
        );
        outstandingCents += remainingCents;
        if (remainingCents > 0 && new Date(invoice.dueDate).getTime() < now) {
          overdueCents += remainingCents;
          overdueCount += 1;
        }
      }
    }
    const confirmedReturns = returns.filter((r) => r.status === 'CONFIRMED');
    const returnsCreditCents = confirmedReturns.reduce(
      (sum, r) => sum + centsOf(r.totalTtc),
      0,
    );

    const stats = {
      ordersCount: confirmedOrders.length,
      totalSpentHt: moneyOfCents(totalSpentHtCents),
      totalSpentTtc: moneyOfCents(totalSpentTtcCents),
      invoicedTtc: moneyOfCents(invoicedCents),
      paidTtc: moneyOfCents(paidCents),
      outstandingTtc: moneyOfCents(outstandingCents),
      overdueTtc: moneyOfCents(overdueCents),
      overdueCount,
      returnsCount: confirmedReturns.length,
      returnsCreditTtc: moneyOfCents(returnsCreditCents),
      firstOrderAt:
        confirmedTimes.length > 0
          ? new Date(Math.min(...confirmedTimes))
          : null,
      lastOrderAt:
        confirmedTimes.length > 0
          ? new Date(Math.max(...confirmedTimes))
          : null,
      averageOrderTtc:
        confirmedOrders.length > 0
          ? moneyOfCents(
              Math.round(totalSpentTtcCents / confirmedOrders.length),
            )
          : '0.00',
    };

    const orderViews = orders.slice(0, 50).map((order) => {
      const invoice = activeInvoiceByOrder.get(order.id);
      return {
        id: order.id,
        // Orders have no number column; reference mirrors the short
        // id used in stock-movement reasons.
        reference: String(order.id).slice(0, 8),
        status: order.status,
        total: moneyString(order.total),
        totalHt: moneyString(order.total),
        discountTotal: moneyString(
          (order as { discountTotal?: unknown }).discountTotal ?? 0,
        ),
        discountLabel:
          (order as { discountLabel?: string | null }).discountLabel ?? null,
        totalTtc: moneyOfCents(orderTtcCents(order)),
        itemsCount: order.items.length,
        totalQuantity: order.items.reduce((sum, i) => sum + i.quantity, 0),
        invoiceId: invoice?.id ?? null,
        invoiceNumber: invoice?.number ?? null,
        invoiceStatus: invoice?.status ?? null,
        returnsCreditTtc: moneyOfCents(
          creditCentsByOrder.get(order.id) ?? 0,
        ),
        createdAt: order.createdAt,
      };
    });

    const invoiceViews = invoices.slice(0, 50).map((invoice) => {
      const totalCents = centsOf(invoice.totalTtc);
      // Credits are shown once, on the active invoice; a CANCELLED
      // predecessor reports 0 so rows never double-count.
      const creditCents =
        invoice.status === 'CANCELLED'
          ? 0
          : (creditCentsByOrder.get(invoice.orderId) ?? 0);
      return {
        id: invoice.id,
        number: invoice.number,
        status: invoice.status,
        orderId: invoice.orderId,
        subtotalHt: moneyString(invoice.subtotalHt),
        discountHt: moneyString(
          (invoice as { discountHt?: unknown }).discountHt ?? 0,
        ),
        discountLabel:
          (invoice as { discountLabel?: string | null }).discountLabel ??
          null,
        totalTva: moneyString(invoice.totalTva),
        totalTtc: moneyString(invoice.totalTtc),
        creditTtc: moneyOfCents(creditCents),
        remainingTtc:
          invoice.status === 'ISSUED'
            ? moneyOfCents(Math.max(0, totalCents - creditCents))
            : '0.00',
        issuedAt: invoice.issuedAt,
        dueDate: invoice.dueDate,
        paidAt: invoice.paidAt ?? null,
      };
    });

    const returnViews = returns.slice(0, 50).map((ret) => ({
      id: ret.id,
      number: ret.number,
      status: ret.status,
      orderId: ret.orderId,
      invoiceId:
        activeInvoiceByOrder.get(ret.orderId)?.id ?? ret.invoiceId ?? null,
      invoiceNumber:
        activeInvoiceByOrder.get(ret.orderId)?.number ??
        ret.invoice?.number ??
        null,
      reason: ret.reason ?? null,
      subtotalHt: moneyString(ret.subtotalHt),
      totalTva: moneyString(ret.totalTva),
      totalTtc: moneyString(ret.totalTtc),
      confirmedAt: ret.confirmedAt ?? ret.createdAt,
      cancelledAt: ret.cancelledAt ?? null,
      createdAt: ret.createdAt,
    }));

    type TimelineEvent = {
      type: 'order' | 'invoice_issued' | 'invoice_paid' | 'return';
      at: Date;
      id: string;
      number: string;
      amountTtc: string;
      status: string;
      orderId: string;
      invoiceId: string | null;
      returnId: string | null;
    };
    const timeline: TimelineEvent[] = [];
    for (const order of orders) {
      timeline.push({
        type: 'order',
        at: new Date(order.createdAt),
        id: order.id,
        number: String(order.id).slice(0, 8),
        amountTtc: moneyOfCents(orderTtcCents(order)),
        status: order.status,
        orderId: order.id,
        invoiceId: activeInvoiceByOrder.get(order.id)?.id ?? null,
        returnId: null,
      });
    }
    for (const invoice of invoices) {
      timeline.push({
        type: 'invoice_issued',
        at: new Date(invoice.issuedAt),
        id: invoice.id,
        number: invoice.number,
        amountTtc: moneyString(invoice.totalTtc),
        status: invoice.status,
        orderId: invoice.orderId,
        invoiceId: invoice.id,
        returnId: null,
      });
      if (invoice.status === 'PAID' && invoice.paidAt) {
        timeline.push({
          type: 'invoice_paid',
          at: new Date(invoice.paidAt),
          id: invoice.id,
          number: invoice.number,
          amountTtc: moneyString(invoice.totalTtc),
          status: invoice.status,
          orderId: invoice.orderId,
          invoiceId: invoice.id,
          returnId: null,
        });
      }
    }
    for (const ret of returns) {
      timeline.push({
        type: 'return',
        at: new Date(ret.confirmedAt ?? ret.createdAt),
        id: ret.id,
        number: ret.number,
        amountTtc: moneyString(ret.totalTtc),
        status: ret.status,
        orderId: ret.orderId,
        invoiceId:
          activeInvoiceByOrder.get(ret.orderId)?.id ?? ret.invoiceId ?? null,
        returnId: ret.id,
      });
    }
    // Newest first; same-instant ties show later lifecycle steps first.
    const typeRank: Record<TimelineEvent['type'], number> = {
      return: 3,
      invoice_paid: 2,
      invoice_issued: 1,
      order: 0,
    };
    timeline.sort(
      (a, b) =>
        b.at.getTime() - a.at.getTime() || typeRank[b.type] - typeRank[a.type],
    );

    // VIEWER: contact data, notes, standing discount and lifetime
    // spend/debt figures are sensitive customer data — redacted.
    // Order/invoice/return history rows (amounts already visible in
    // the sales/invoice lists) stay.
    const redact = !canSeeFinance(role);
    return {
      customer: {
        id: customer.id,
        name: customer.name,
        email: redact ? null : (customer.email ?? null),
        phone: redact ? null : (customer.phone ?? null),
        address: redact ? null : (customer.address ?? null),
        notes: redact ? null : (customer.notes ?? null),
        discountPercent: redact
          ? null
          : moneyString(
              (customer as { discountPercent?: unknown }).discountPercent ??
                0,
            ),
        archivedAt: customer.archivedAt ?? null,
        createdAt: customer.createdAt,
        updatedAt: customer.updatedAt,
      },
      stats: redact
        ? {
            ...stats,
            totalSpentHt: null,
            totalSpentTtc: null,
            invoicedTtc: null,
            paidTtc: null,
            outstandingTtc: null,
            overdueTtc: null,
            returnsCreditTtc: null,
            averageOrderTtc: null,
          }
        : stats,
      orders: orderViews,
      invoices: invoiceViews,
      returns: returnViews,
      timeline: timeline.slice(0, 100),
    };
  }

  /** Soft-archive: order history keeps its customerName snapshot. */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      const customer = existing.archivedAt
        ? existing
        : await tx.customer.update({
            where: { id },
            data: { archivedAt: new Date() },
          });
      if (!existing.archivedAt) {
        await this.audit.recordFor(
          auth,
          organizationId,
          'customer.archive',
          'customer',
          id,
          null,
          tx,
        );
      }
      const [withStats] = await this.withStats(tx, organizationId, [customer]);
      return withStats;
    });
  }

  async restore(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      const customer = existing.archivedAt
        ? await tx.customer.update({
            where: { id },
            data: { archivedAt: null },
          })
        : existing;
      if (existing.archivedAt) {
        await this.audit.recordFor(
          auth,
          organizationId,
          'customer.restore',
          'customer',
          id,
          null,
          tx,
        );
      }
      const [withStats] = await this.withStats(tx, organizationId, [customer]);
      return withStats;
    });
  }
}
