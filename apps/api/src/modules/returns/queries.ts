/** Return reads, derived invoice-credit view and credit-note PDF
 * (split from returns.service.ts). */
import { TenantTx } from '../../prisma/prisma.service';
import { Page, Role, moneyString, normalizePagination, toPage } from '../common/common';
import { CustomerReturnStatus } from './returns.dto';
import { generateCustomerReturnPdf } from './returns.pdf';
import { ReturnsDeps } from './deps';
import { InvoiceCreditView, centsOf, customerReturnView, moneyOfCents } from './views';
import { NotFoundException } from '@nestjs/common';

export async function listReturns(
  deps: ReturnsDeps,
  organizationId: string,
  filters: { status?: CustomerReturnStatus; orderId?: string } = {},
  role?: Role,
  options: { limit?: number; offset?: number } = {},
): Promise<Page<ReturnType<typeof customerReturnView>>> {

  const { limit, offset } = normalizePagination(options.limit, options.offset);
  const where = {
    organizationId,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.orderId ? { orderId: filters.orderId } : {}),
  };
  return deps.prisma.withOrganization(organizationId, async (tx) => {
    const rows = await tx.customerReturn.findMany({
      where,
      include: { items: true },
      orderBy: [{ confirmedAt: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      skip: offset,
    });
    const total =
      typeof tx.customerReturn.count === 'function'
        ? await tx.customerReturn.count({ where })
        : offset + rows.length;
    const items = await withCredit(
      tx,
      organizationId,
      rows as never[],
      role,
    );
    return toPage(items, total, limit, offset);
  });
}

export async function findReturnInOrg(tx: TenantTx, organizationId: string, id: string) {
  const row = await tx.customerReturn.findFirst({
    where: { id, organizationId },
    include: { items: true },
  });
  if (!row) throw new NotFoundException('Customer return not found.');
  return row;
}

export async function getReturn(
  deps: ReturnsDeps,
  organizationId: string,
  id: string,
  role?: Role,
) {
  return deps.prisma.withOrganization(organizationId, async (tx) => {
    const row = await findReturnInOrg(tx, organizationId, id);
    const [view] = await withCredit(
      tx,
      organizationId,
      [row as never],
      role,
    );
    return view;
  });
}

/**
 * Attach the derived invoice-credit view (batched, no N+1) inside
 * the caller's org-scoped transaction. Queries run sequentially:
 * concurrent queries on one interactive-transaction client are not
 * safe with connection_limit=1 pooling.
 */
export async function withCredit(
  tx: TenantTx,
  organizationId: string,
  rows: Record<string, unknown>[],
  role?: Role,
) {

  if (rows.length === 0) return [];
  const orderIds = [...new Set(rows.map((r) => r.orderId as string))];
  const invoices = await tx.invoice.findMany({
    where: {
      organizationId,
      orderId: { in: orderIds },
      status: { not: 'CANCELLED' },
    },
    orderBy: { issuedAt: 'desc' },
    select: {
      id: true,
      orderId: true,
      number: true,
      status: true,
      totalTtc: true,
    },
  });
  const confirmed = await tx.customerReturn.findMany({
    where: {
      organizationId,
      orderId: { in: orderIds },
      status: 'CONFIRMED',
    },
    select: { orderId: true, totalTtc: true },
  });
  const invoiceByOrder = new Map<string, (typeof invoices)[number]>();
  for (const invoice of invoices) {
    if (!invoiceByOrder.has(invoice.orderId)) {
      invoiceByOrder.set(invoice.orderId, invoice);
    }
  }
  const creditsByOrder = new Map<string, number>();
  for (const ret of confirmed) {
    creditsByOrder.set(
      ret.orderId,
      (creditsByOrder.get(ret.orderId) ?? 0) + centsOf(ret.totalTtc),
    );
  }
  return rows.map((row) => {
    const invoice = invoiceByOrder.get(row.orderId as string);
    let credit: InvoiceCreditView | null = null;
    if (invoice) {
      const invoiceCents = centsOf(invoice.totalTtc);
      const totalCreditsCents = creditsByOrder.get(row.orderId as string) ?? 0;
      credit = {
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
        invoiceStatus: invoice.status,
        invoiceTotalTtc: moneyOfCents(invoiceCents),
        creditAmountTtc:
          row.status === 'CONFIRMED'
            ? moneyString(row.totalTtc)
            : '0.00',
        totalCreditsTtc: moneyOfCents(totalCreditsCents),
        remainingBalanceTtc: moneyOfCents(
          Math.max(0, invoiceCents - totalCreditsCents),
        ),
        excessCreditTtc: moneyOfCents(
          Math.max(0, totalCreditsCents - invoiceCents),
        ),
      };
    }
    return customerReturnView(row, credit, role);
  });
}

/** withCredit in its own org-scoped transaction (post-commit reads). */

export async function withCreditScoped(
  deps: ReturnsDeps,
  organizationId: string,
  rows: Record<string, unknown>[],
) {

  return deps.prisma.withOrganization(organizationId, (tx) =>
    withCredit(tx, organizationId, rows),
  );
}

export async function returnPdf(
  deps: ReturnsDeps,
  organizationId: string,
  id: string,
  locale: 'fr' | 'en' = 'fr',
) {
  const { row, view } = await deps.prisma.withOrganization(
    organizationId,
    async (tx) => {
      const found = await findReturnInOrg(tx, organizationId, id);
      const [creditView] = await withCredit(tx, organizationId, [
        found as never,
      ]);
      return { row: found, view: creditView };
    },
  );
  const buffer = await generateCustomerReturnPdf(
    {
      number: row.number,
      status: row.status,
      confirmedAt: row.confirmedAt ?? row.createdAt,
      reason: row.reason ?? null,
      invoiceNumber: view.invoiceNumber,
      subtotalHt: moneyString(row.subtotalHt),
      totalTva: moneyString(row.totalTva),
      totalTtc: moneyString(row.totalTtc),
      customerSnapshot: (row.customerSnapshot ?? {}) as Record<
        string,
        unknown
      >,
      orgSnapshot: (row.orgSnapshot ?? {}) as Record<string, unknown>,
      items: view.items as unknown as Record<string, unknown>[],
    },
    locale,
  );
  const safeNumber = row.number.replace(/[^A-Za-z0-9-]/g, '');
  return { buffer, filename: `credit-note-${safeNumber}.pdf` };
}
