/**
 * Customer returns / credit notes (avoirs), RET-YYYY-NNNN.
 *
 * Lifecycle: CONFIRMED at creation — there is no draft. Creation is
 * one serializable transaction that validates the returnable
 * quantities, mints the number from the per-organization/year
 * counter (invoice pattern), snapshots prices/cost/tax from the
 * order lines (taxRate from the order's invoice line when invoiced,
 * so the credit matches the invoice exactly, else the product's
 * current rate), restocks RESELLABLE lines (level + cached product
 * total + lots + ledger) and writes DAMAGED lines off with a
 * zero-quantity ledger row (never restocked, cost not recovered).
 * ADMIN+ cancel reverses the resellable restock exactly once
 * (atomic status claim; second cancel is an idempotent no-op) and
 * fails, leaving the return CONFIRMED, when the restocked units are
 * no longer available.
 *
 * Money: positive credit magnitudes, integer cents per line like
 * invoices (lineTva = round(lineHt x taxRate%)). The credited HT is
 * what the customer actually paid: the order discount (promo /
 * customer pricing) is allocated over order lines exactly as
 * invoicing does (proportional, largest remainder, items sorted by
 * id), and each return credits the discounted line HT pro-rata to
 * quantity with cumulative rounding — credit for the first q units
 * is round(discountedLineHt * q / soldQty), so partial returns sum
 * exactly to the discounted line total (and to the invoice line)
 * when everything comes back. Crediting qty x unitPrice on a
 * discounted order would overstate the avoir by the discount share.
 * unitPrice stays the pre-discount snapshot for display.
 * An issued invoice is never mutated: the return links
 * to the order's active invoice and the remaining balance is
 * derived (see InvoiceCreditView). Reports/treasury book the credit
 * in the period of confirmedAt.
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, Role } from '../common/common';
import { CreateCustomerReturnDto, CustomerReturnStatus } from './returns.dto';
import { cancelReturn } from './cancel';
import { createReturn } from './create';
import { ReturnsDeps } from './deps';
import { getReturn, listReturns, returnPdf } from './queries';

export { apportionReturnLots } from './apportion';
export { customerReturnView } from './views';
export type { InvoiceCreditView, ReturnLineView } from './views';

/**
 * Thin Nest facade over ./returns/* (views, apportionment, queries,
 * creation and cancellation were split out of this file without
 * behaviour change).
 */
@Injectable()
export class CustomerReturnsService {
  private readonly deps: ReturnsDeps;

  constructor(
    prisma: PrismaService,
    audit: AuditService = new AuditService(prisma),
    alerts: AlertsService = new AlertsService(prisma),
  ) {
    this.deps = { prisma, audit, alerts };
  }

  async list(
    organizationId: string,
    filters: { status?: CustomerReturnStatus; orderId?: string } = {},
    role?: Role,
    options: { limit?: number; offset?: number } = {},
  ) {
    return listReturns(this.deps, organizationId, filters, role, options);
  }

  async get(organizationId: string, id: string, role?: Role) {
    return getReturn(this.deps, organizationId, id, role);
  }

  async create(auth: AuthContext, dto: CreateCustomerReturnDto) {
    return createReturn(this.deps, auth, dto);
  }

  async cancel(auth: AuthContext, id: string) {
    return cancelReturn(this.deps, auth, id);
  }

  async pdf(organizationId: string, id: string, locale: 'fr' | 'en' = 'fr') {
    return returnPdf(this.deps, organizationId, id, locale);
  }
}
