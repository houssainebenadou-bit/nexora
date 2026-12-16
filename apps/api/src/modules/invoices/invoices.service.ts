import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  customerSnapshotForRole,
  isUniqueConstraintError,
  moneyNumber,
  moneyString,
  normalizePagination,
  Page,
  Role,
  toPage,
} from '../common/common';
import { CreateInvoiceDto, InvoiceStatus } from './invoices.dto';
import { generateInvoicePdf } from './invoices.pdf';
import {
  allocateProportionalCents,
  centsOf,
  moneyOfCents,
} from '../promos/promos.service';

/** Serialise an invoice; money fields are 2-decimal strings. */
export function invoiceView(invoice: Record<string, unknown>, role?: Role) {
  return {
    id: invoice.id,
    organizationId: invoice.organizationId,
    orderId: invoice.orderId,
    number: invoice.number,
    issuedAt: invoice.issuedAt,
    dueDate: invoice.dueDate,
    paidAt: invoice.paidAt ?? null,
    status: invoice.status,
    // subtotalHt is AFTER discount; gross HT = subtotalHt + discountHt.
    subtotalHt: moneyString(invoice.subtotalHt),
    discountHt: moneyString(invoice.discountHt ?? 0),
    discountLabel: invoice.discountLabel ?? null,
    totalTva: moneyString(invoice.totalTva),
    totalTtc: moneyString(invoice.totalTtc),
    // VIEWER: snapshot contact data redacted to the name only.
    customerSnapshot: customerSnapshotForRole(invoice.customerSnapshot, role),
    orgSnapshot: invoice.orgSnapshot,
    lines: invoice.lines,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt ?? invoice.createdAt,
  };
}

/**
 * Moroccan invoicing. Prices on sales orders are HT; TVA is applied
 * per line at the product's current taxRate:
 *   grossLineHt = round2(quantity * unitPrice)
 *   lineHt      = grossLineHt - allocated share of the order discount
 *   lineTva     = round2(lineHt * taxRate / 100)   (TVA on discounted HT)
 * The order discount (promo / customer pricing) is allocated over
 * lines proportionally to gross HT, largest-remainder cents, lines
 * sorted by order-item id so return credits allocate identically.
 * subtotalHt is the discounted HT (= order.total); discountHt and
 * discountLabel snapshot the order's discount. Each line JSON keeps
 * grossLineHt + discountHt + discounted lineHt.
 * Totals are the sums of the rounded lines (integer cents throughout).
 * Numbering is FAC-YYYY-NNNN from a per-organization/year counter
 * incremented inside the same transaction. Customer, organization and
 * lines are frozen snapshots.
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  async list(
    organizationId: string,
    status?: InvoiceStatus,
    role?: Role,
    options: { limit?: number; offset?: number } = {},
  ): Promise<Page<ReturnType<typeof invoiceView>>> {
    const { limit, offset } = normalizePagination(options.limit, options.offset);
    const where = { organizationId, ...(status ? { status } : {}) };
    const { invoices, total } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const invoices = await tx.invoice.findMany({
          where,
          orderBy: { issuedAt: 'desc' },
          take: limit,
          skip: offset,
        });
        const total =
          typeof tx.invoice.count === 'function'
            ? await tx.invoice.count({ where })
            : offset + invoices.length;
        return { invoices, total };
      },
    );
    return toPage(
      invoices.map((i) => invoiceView(i as never, role)),
      total,
      limit,
      offset,
    );
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const invoice = await tx.invoice.findFirst({
      where: { id, organizationId },
    });
    if (!invoice) throw new NotFoundException('Invoice not found.');
    return invoice;
  }

  async get(organizationId: string, id: string, role?: Role) {
    const invoice = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    return invoiceView(invoice as never, role);
  }

  async create(auth: AuthContext, dto: CreateInvoiceDto) {
    // One retry: a concurrent first-invoice-of-the-year can race the
    // counter row creation (P2002) or serializable snapshot (P2034).
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.createOnce(auth, dto);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (attempt === 0 && (isUniqueConstraintError(error) || code === 'P2034')) {
          continue;
        }
        throw error;
      }
    }
    throw new Error('unreachable');
  }

  private async createOnce(auth: AuthContext, dto: CreateInvoiceDto) {
    const invoice = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const order = await tx.salesOrder.findFirst({
          where: { id: dto.orderId, organizationId: auth.organizationId },
          include: {
            items: true,
            customer: {
              select: { name: true, email: true, phone: true, address: true },
            },
          },
        });
        if (!order) throw new NotFoundException('Order not found.');
        if (order.status !== 'CONFIRMED') {
          throw new BadRequestException(
            'Only confirmed orders can be invoiced.',
          );
        }
        const active = await tx.invoice.findFirst({
          where: {
            organizationId: auth.organizationId,
            orderId: order.id,
            status: { not: 'CANCELLED' },
          },
          select: { id: true, number: true },
        });
        if (active) {
          throw new ConflictException(
            `Order already has an active invoice (${active.number}).`,
          );
        }
        const organization = await tx.organization.findUnique({
          where: { id: auth.organizationId },
        });
        if (!organization) {
          throw new NotFoundException('Organization not found.');
        }
        const products = await tx.product.findMany({
          where: {
            organizationId: auth.organizationId,
            id: { in: order.items.map((i) => i.productId) },
          },
          select: { id: true, taxRate: true },
        });
        const taxRateByProduct = new Map(
          products.map((p) => [p.id, p.taxRate ?? 20]),
        );

        // Allocate the order discount over lines (see class doc).
        const grossCentsByItem = new Map(
          order.items.map((item) => [
            item.id,
            Math.round(moneyNumber(item.unitPrice) * 100) * item.quantity,
          ]),
        );
        const grossSubtotalCents = [...grossCentsByItem.values()].reduce(
          (sum, cents) => sum + cents,
          0,
        );
        const discountCents = Math.min(
          grossSubtotalCents,
          Math.max(
            0,
            centsOf(
              (order as { discountTotal?: unknown }).discountTotal ?? 0,
            ),
          ),
        );
        const sortedItems = [...order.items].sort((a, b) =>
          String(a.id).localeCompare(String(b.id)),
        );
        const allocation = allocateProportionalCents(
          sortedItems.map((item) => grossCentsByItem.get(item.id) ?? 0),
          discountCents,
        );
        const discountByItem = new Map(
          sortedItems.map((item, index) => [item.id, allocation[index]]),
        );

        let subtotalCents = 0;
        let tvaCents = 0;
        const lines = order.items.map((item) => {
          const taxRate = taxRateByProduct.get(item.productId) ?? 20;
          const grossLineHtCents = grossCentsByItem.get(item.id) ?? 0;
          const lineDiscountCents = discountByItem.get(item.id) ?? 0;
          const lineHtCents = grossLineHtCents - lineDiscountCents;
          const lineTvaCents = Math.round((lineHtCents * taxRate) / 100);
          subtotalCents += lineHtCents;
          tvaCents += lineTvaCents;
          return {
            productId: item.productId,
            productName: item.productName,
            sku: item.sku,
            quantity: item.quantity,
            unitPrice: moneyString(item.unitPrice),
            taxRate,
            grossLineHt: moneyOfCents(grossLineHtCents),
            discountHt: moneyOfCents(lineDiscountCents),
            lineHt: moneyOfCents(lineHtCents),
            lineTva: moneyOfCents(lineTvaCents),
            lineTtc: moneyOfCents(lineHtCents + lineTvaCents),
          };
        });

        const issuedAt = new Date();
        const dueDate = dto.dueDate
          ? new Date(dto.dueDate)
          : new Date(issuedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
        if (Number.isNaN(dueDate.getTime())) {
          throw new BadRequestException('dueDate is not a valid date.');
        }

        const year = issuedAt.getUTCFullYear();
        const counter = await tx.invoiceCounter.upsert({
          where: {
            organizationId_year: {
              organizationId: auth.organizationId,
              year,
            },
          },
          create: {
            organizationId: auth.organizationId,
            year,
            lastNumber: 1,
          },
          update: { lastNumber: { increment: 1 } },
        });
        const number = `FAC-${year}-${String(counter.lastNumber).padStart(4, '0')}`;

        const created = await tx.invoice.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            number,
            issuedAt,
            dueDate,
            status: 'ISSUED',
            subtotalHt: moneyOfCents(subtotalCents),
            discountHt: moneyOfCents(discountCents),
            discountLabel:
              discountCents > 0
                ? ((order as { discountLabel?: string | null })
                    .discountLabel ?? null)
                : null,
            totalTva: moneyOfCents(tvaCents),
            totalTtc: moneyOfCents(subtotalCents + tvaCents),
            customerSnapshot: {
              name: order.customer?.name ?? order.customerName,
              email: order.customer?.email ?? null,
              phone: order.customer?.phone ?? null,
              address: order.customer?.address ?? null,
            } as never,
            orgSnapshot: {
              name: organization.name,
              legalName: organization.legalName ?? null,
              ice: organization.ice ?? null,
              taxId: organization.taxId ?? null,
              rc: organization.rc ?? null,
              address: organization.address ?? null,
              phone: organization.phone ?? null,
            } as never,
            lines: lines as never,
          },
        });
        await this.audit.recordFor(auth, auth.organizationId, 'invoice.issue', 'invoice', created.id, {
          number: created.number,
          orderId: dto.orderId,
          totalTtc: moneyString(created.totalTtc),
        }, tx);
        return created;
      },
      { isolationLevel: 'Serializable' },
    );
    this.alerts.scheduleEvaluate(auth.organizationId);
    return invoiceView(invoice as never);
  }

  /** Mark paid (operational: invoices:create). Idempotent when PAID. */
  async pay(auth: AuthContext, id: string) {
    const { view, paid } = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const existing = await this.findInOrg(tx, auth.organizationId, id);
        if (existing.status === 'PAID') {
          return { view: invoiceView(existing as never), paid: false };
        }
        if (existing.status === 'CANCELLED') {
          throw new BadRequestException('A cancelled invoice cannot be paid.');
        }
        const { count } = await tx.invoice.updateMany({
          where: { id, organizationId: auth.organizationId, status: 'ISSUED' },
          data: { status: 'PAID', paidAt: new Date() },
        });
        if (count === 0) {
          return {
            view: invoiceView(
              (await this.findInOrg(tx, auth.organizationId, id)) as never,
            ),
            paid: false,
          };
        }
        await this.audit.recordFor(auth, auth.organizationId, 'invoice.pay', 'invoice', id, {
          number: existing.number,
        }, tx);
        return {
          view: invoiceView(
            (await this.findInOrg(tx, auth.organizationId, id)) as never,
          ),
          paid: true,
        };
      },
    );
    if (paid) this.alerts.scheduleEvaluate(auth.organizationId);
    return view;
  }

  /** Cancel (invoices:cancel, ADMIN+). Paid invoices are final. */
  async cancel(auth: AuthContext, id: string) {
    const { view, cancelled } = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const existing = await this.findInOrg(tx, auth.organizationId, id);
        if (existing.status === 'CANCELLED') {
          return { view: invoiceView(existing as never), cancelled: false };
        }
        if (existing.status === 'PAID') {
          throw new BadRequestException('A paid invoice cannot be cancelled.');
        }
        await tx.invoice.updateMany({
          where: { id, organizationId: auth.organizationId, status: 'ISSUED' },
          data: { status: 'CANCELLED' },
        });
        await this.audit.recordFor(auth, auth.organizationId, 'invoice.cancel', 'invoice', id, {
          number: existing.number,
        }, tx);
        return {
          view: invoiceView(
            (await this.findInOrg(tx, auth.organizationId, id)) as never,
          ),
          cancelled: true,
        };
      },
    );
    if (cancelled) this.alerts.scheduleEvaluate(auth.organizationId);
    return view;
  }

  async pdf(organizationId: string, id: string, locale: 'fr' | 'en' = 'fr') {
    const invoice = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    const buffer = await generateInvoicePdf(
      {
        number: invoice.number,
        issuedAt: invoice.issuedAt,
        dueDate: invoice.dueDate,
        status: invoice.status,
        subtotalHt: moneyString(invoice.subtotalHt),
        discountHt: moneyString(
          (invoice as { discountHt?: unknown }).discountHt ?? 0,
        ),
        discountLabel:
          (invoice as { discountLabel?: string | null }).discountLabel ??
          null,
        totalTva: moneyString(invoice.totalTva),
        totalTtc: moneyString(invoice.totalTtc),
        customerSnapshot: (invoice.customerSnapshot ?? {}) as Record<
          string,
          unknown
        >,
        orgSnapshot: (invoice.orgSnapshot ?? {}) as Record<string, unknown>,
        lines: (invoice.lines ?? []) as Record<string, unknown>[],
      },
      locale,
    );
    const safeNumber = invoice.number.replace(/[^A-Za-z0-9-]/g, '');
    return { buffer, filename: `invoice-${safeNumber}.pdf` };
  }
}
