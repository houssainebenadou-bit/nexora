import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../prisma/prisma.service';
import { AlertsService } from './alerts.service';
import { AuditService } from './audit.service';
import {
  AuthContext,
  isUniqueConstraintError,
  moneyNumber,
  moneyString,
} from './common';
import { LotAllocation, restoreAllocations } from './lots';
import {
  CreateCustomerReturnDto,
  CustomerReturnStatus,
  ReturnCondition,
} from './returns.dto';
import { generateCustomerReturnPdf } from './returns.pdf';
import { allocateProportionalCents } from './promos.service';
import {
  decrementLevel,
  ensureDefaultWarehouse,
  incrementLevel,
  resolveWarehouse,
} from './stock-helpers';

const centsOf = (value: unknown) => Math.round(moneyNumber(value) * 100);
const moneyOfCents = (cents: number) => (cents / 100).toFixed(2);

export interface ReturnLineView {
  id: unknown;
  orderItemId: unknown;
  productId: unknown;
  productName: unknown;
  sku: unknown;
  condition: unknown;
  quantity: unknown;
  unitPrice: string;
  costPrice: string;
  taxRate: unknown;
  lineHt: string;
  lineTva: string;
  lineTtc: string;
  lotAllocations: unknown;
}

export interface InvoiceCreditView {
  invoiceId: string;
  invoiceNumber: string;
  invoiceStatus: string;
  invoiceTotalTtc: string;
  /** This return's credit (0.00 once cancelled). */
  creditAmountTtc: string;
  /** Sum of all CONFIRMED returns against the order. */
  totalCreditsTtc: string;
  /** max(0, invoiceTotalTtc - totalCreditsTtc). */
  remainingBalanceTtc: string;
  /** max(0, totalCreditsTtc - invoiceTotalTtc): refund still owed. */
  excessCreditTtc: string;
}

/** Serialise a customer return; money fields are 2-decimal strings. */
export function customerReturnView(
  row: Record<string, unknown>,
  credit: InvoiceCreditView | null = null,
) {
  const items = (row.items as Record<string, unknown>[] | undefined) ?? [];
  return {
    id: row.id,
    organizationId: row.organizationId,
    orderId: row.orderId,
    // Derived: the order's active invoice when one exists, else the
    // invoice linked at creation (possibly since cancelled).
    invoiceId: credit?.invoiceId ?? row.invoiceId ?? null,
    invoiceNumber: credit?.invoiceNumber ?? null,
    customerId: row.customerId,
    customerName: row.customerName,
    warehouseId: row.warehouseId ?? null,
    warehouseName: row.warehouseName ?? null,
    number: row.number,
    status: row.status,
    reason: row.reason ?? null,
    subtotalHt: moneyString(row.subtotalHt),
    totalTva: moneyString(row.totalTva),
    totalTtc: moneyString(row.totalTtc),
    items: items.map(
      (item): ReturnLineView => ({
        id: item.id,
        orderItemId: item.orderItemId ?? null,
        productId: item.productId,
        productName: item.productName,
        sku: item.sku,
        condition: item.condition ?? 'RESELLABLE',
        quantity: item.quantity,
        unitPrice: moneyString(item.unitPrice),
        costPrice: moneyString(item.costPrice ?? 0),
        taxRate: item.taxRate ?? 20,
        lineHt: moneyString(item.lineHt),
        lineTva: moneyString(item.lineTva),
        lineTtc: moneyString(item.lineTtc),
        lotAllocations: item.lotAllocations ?? null,
      }),
    ),
    credit,
    customerSnapshot: row.customerSnapshot,
    orgSnapshot: row.orgSnapshot,
    createdById: row.createdById,
    confirmedAt: row.confirmedAt ?? row.createdAt,
    cancelledAt: row.cancelledAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  };
}

interface AllocationBucket {
  lotId: string | null;
  lotNumber: string;
  expiryDate: string | null;
  weight: number;
  alreadyRestored: number;
}

const allocationKey = (a: {
  lotId?: string | null;
  lotNumber: string;
  expiryDate?: string | null;
}) =>
  `${a.lotId ?? ''}|${a.lotNumber}|${a.expiryDate ? new Date(a.expiryDate).toISOString() : ''}`;

/**
 * Apportion a partial resellable return across the lots the sale
 * consumed, proportionally to the original allocations and taking
 * earlier confirmed returns into account (cumulative largest-
 * remainder apportionment, so successive partial returns never
 * restore more of a lot than was sold from it). Quantity not covered
 * by recorded allocations (pre-round-3 sales) goes to a documented
 * return lot named after the return number, with no invented expiry.
 */
export function apportionReturnLots(input: {
  soldAllocations: LotAllocation[] | null | undefined;
  soldQuantity: number;
  alreadyRestored: LotAllocation[];
  quantity: number;
  returnNumber: string;
}): LotAllocation[] {
  const restoredByKey = new Map<string, number>();
  for (const a of input.alreadyRestored) {
    if (a && a.quantity > 0) {
      restoredByKey.set(
        allocationKey(a),
        (restoredByKey.get(allocationKey(a)) ?? 0) + a.quantity,
      );
    }
  }
  const buckets: AllocationBucket[] = (input.soldAllocations ?? [])
    .filter((a) => a && a.quantity > 0)
    .map((a) => ({
      lotId: a.lotId ?? null,
      lotNumber: a.lotNumber,
      expiryDate: a.expiryDate
        ? new Date(a.expiryDate).toISOString()
        : null,
      weight: a.quantity,
      alreadyRestored: 0,
    }));
  // Merge duplicate buckets (same lot recorded twice).
  const merged = new Map<string, AllocationBucket>();
  for (const bucket of buckets) {
    const key = allocationKey(bucket);
    const existing = merged.get(key);
    if (existing) existing.weight += bucket.weight;
    else merged.set(key, bucket);
  }
  const list = [...merged.values()];
  const allocatedWeight = list.reduce((sum, b) => sum + b.weight, 0);
  if (allocatedWeight < input.soldQuantity) {
    list.push({
      lotId: null,
      lotNumber: input.returnNumber,
      expiryDate: null,
      weight: input.soldQuantity - allocatedWeight,
      alreadyRestored: 0,
    });
  }
  for (const bucket of list) {
    bucket.alreadyRestored = restoredByKey.get(allocationKey(bucket)) ?? 0;
  }
  const alreadyTotal = list.reduce((sum, b) => sum + b.alreadyRestored, 0);
  const cumulative = alreadyTotal + input.quantity;

  // Cumulative proportional target per bucket (largest remainder).
  const ideals = list.map(
    (b) => (cumulative * b.weight) / Math.max(1, input.soldQuantity),
  );
  const targets = ideals.map((ideal, i) =>
    Math.min(list[i].weight, Math.floor(ideal)),
  );
  let remainder = cumulative - targets.reduce((sum, t) => sum + t, 0);
  const byFraction = list
    .map((_, i) => i)
    .sort((a, b) => ideals[b] - Math.floor(ideals[b]) - (ideals[a] - Math.floor(ideals[a])));
  for (const i of byFraction) {
    if (remainder <= 0) break;
    if (targets[i] < list[i].weight) {
      targets[i] += 1;
      remainder -= 1;
    }
  }
  const deltas = list.map((b, i) => Math.max(0, targets[i] - b.alreadyRestored));
  // Clamping (apportionment paradox / pre-existing drift) can leave
  // the sum off; settle it on the buckets furthest from their ideal.
  let diff = input.quantity - deltas.reduce((sum, d) => sum + d, 0);
  while (diff !== 0) {
    let best = -1;
    let bestDeficit = diff > 0 ? -Infinity : Infinity;
    list.forEach((bucket, i) => {
      const deficit = ideals[i] - bucket.alreadyRestored - deltas[i];
      if (diff > 0 && bucket.alreadyRestored + deltas[i] < bucket.weight && deficit > bestDeficit) {
        best = i;
        bestDeficit = deficit;
      }
      if (diff < 0 && deltas[i] > 0 && deficit < bestDeficit) {
        best = i;
        bestDeficit = deficit;
      }
    });
    if (best < 0) break; // no capacity left; caller invariant check fires
    deltas[best] += diff > 0 ? 1 : -1;
    diff += diff > 0 ? -1 : 1;
  }
  return list
    .map((bucket, i) => ({
      lotId: bucket.lotId as string,
      lotNumber: bucket.lotNumber,
      expiryDate: bucket.expiryDate,
      quantity: deltas[i],
    }))
    .filter((a) => a.quantity > 0);
}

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
@Injectable()
export class CustomerReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  async list(
    organizationId: string,
    filters: { status?: CustomerReturnStatus; orderId?: string } = {},
  ) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const rows = await tx.customerReturn.findMany({
        where: {
          organizationId,
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.orderId ? { orderId: filters.orderId } : {}),
        },
        include: { items: true },
        orderBy: [{ confirmedAt: 'desc' }, { createdAt: 'desc' }],
        take: 200,
      });
      return this.withCredit(tx, organizationId, rows as never[]);
    });
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const row = await tx.customerReturn.findFirst({
      where: { id, organizationId },
      include: { items: true },
    });
    if (!row) throw new NotFoundException('Customer return not found.');
    return row;
  }

  async get(organizationId: string, id: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const row = await this.findInOrg(tx, organizationId, id);
      const [view] = await this.withCredit(tx, organizationId, [row as never]);
      return view;
    });
  }

  /**
   * Attach the derived invoice-credit view (batched, no N+1) inside
   * the caller's org-scoped transaction. Queries run sequentially:
   * concurrent queries on one interactive-transaction client are not
   * safe with connection_limit=1 pooling.
   */
  private async withCredit(
    tx: TenantTx,
    organizationId: string,
    rows: Record<string, unknown>[],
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
      return customerReturnView(row, credit);
    });
  }

  /** withCredit in its own org-scoped transaction (post-commit reads). */
  private async withCreditScoped(
    organizationId: string,
    rows: Record<string, unknown>[],
  ) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      this.withCredit(tx, organizationId, rows),
    );
  }

  async create(auth: AuthContext, dto: CreateCustomerReturnDto) {
    // One retry: a concurrent first-return-of-the-year can race the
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

  private async createOnce(auth: AuthContext, dto: CreateCustomerReturnDto) {
    const organizationId = auth.organizationId;
    const created = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const order = await tx.salesOrder.findFirst({
          where: { id: dto.orderId, organizationId },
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
            'Only confirmed orders can have customer returns.',
          );
        }
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
        });
        if (!organization) {
          throw new NotFoundException('Organization not found.');
        }

        // Resolve + merge request lines (same order line + condition).
        type OrderItem = (typeof order.items)[number];
        const merged = new Map<
          string,
          { item: OrderItem; condition: ReturnCondition; quantity: number }
        >();
        for (const line of dto.items ?? []) {
          if (
            !Number.isInteger(line.quantity) ||
            line.quantity < 1 ||
            line.quantity > 1_000_000
          ) {
            throw new BadRequestException(
              'Return quantities must be positive integers.',
            );
          }
          const condition: ReturnCondition = line.condition ?? 'RESELLABLE';
          if (condition !== 'RESELLABLE' && condition !== 'DAMAGED') {
            throw new BadRequestException(
              'condition must be RESELLABLE or DAMAGED.',
            );
          }
          let item: OrderItem | undefined;
          if (line.orderItemId) {
            item = order.items.find((i) => i.id === line.orderItemId);
            if (!item) {
              throw new NotFoundException('Order item not found.');
            }
            if (line.productId && line.productId !== item.productId) {
              throw new BadRequestException(
                'productId does not match the given orderItemId.',
              );
            }
          } else if (line.productId) {
            const matches = order.items.filter(
              (i) => i.productId === line.productId,
            );
            if (matches.length === 0) {
              throw new BadRequestException(
                'Product is not on this order; return lines must reference order items.',
              );
            }
            if (matches.length > 1) {
              throw new BadRequestException(
                'Product appears on several order lines; use orderItemId.',
              );
            }
            item = matches[0];
          } else {
            throw new BadRequestException(
              'Each return line needs an orderItemId (or a productId on the order).',
            );
          }
          const key = `${item.id}|${condition}`;
          const existing = merged.get(key);
          if (existing) existing.quantity += line.quantity;
          else merged.set(key, { item, condition, quantity: line.quantity });
        }
        if (merged.size === 0) {
          throw new BadRequestException('A return needs at least one line.');
        }
        const lines = [...merged.values()];

        // Already-returned quantities (CONFIRMED returns only; a
        // cancelled return frees its quantities again).
        const priorReturns = await tx.customerReturn.findMany({
          where: { organizationId, orderId: order.id, status: 'CONFIRMED' },
          include: { items: true },
        });
        const returnedByItem = new Map<string, number>();
        const restoredByItem = new Map<string, LotAllocation[]>();
        for (const prior of priorReturns) {
          for (const priorItem of prior.items) {
            if (!priorItem.orderItemId) continue;
            returnedByItem.set(
              priorItem.orderItemId,
              (returnedByItem.get(priorItem.orderItemId) ?? 0) +
                priorItem.quantity,
            );
            if (priorItem.condition === 'RESELLABLE') {
              const allocations =
                (priorItem.lotAllocations as LotAllocation[] | null) ?? [];
              restoredByItem.set(priorItem.orderItemId, [
                ...(restoredByItem.get(priorItem.orderItemId) ?? []),
                ...allocations,
              ]);
            }
          }
        }
        const requestedByItem = new Map<string, number>();
        for (const line of lines) {
          requestedByItem.set(
            line.item.id,
            (requestedByItem.get(line.item.id) ?? 0) + line.quantity,
          );
        }
        for (const [orderItemId, requested] of requestedByItem) {
          const item = order.items.find((i) => i.id === orderItemId)!;
          const already = returnedByItem.get(orderItemId) ?? 0;
          const returnable = item.quantity - already;
          if (requested > returnable) {
            throw new BadRequestException(
              `Cannot return ${requested} unit(s) of "${item.productName}" (${item.sku}): ` +
                `${item.quantity} sold, ${already} already returned, ${Math.max(0, returnable)} returnable.`,
            );
          }
        }

        // Restock warehouse: explicit (tenant-checked, archived
        // rejected), else the order's fulfilment warehouse even if
        // since archived (goods physically return there), else default.
        let warehouse: { id: string; name: string };
        if (dto.warehouseId) {
          warehouse = await resolveWarehouse(tx, organizationId, dto.warehouseId);
        } else if (order.warehouseId) {
          warehouse =
            (await tx.warehouse.findFirst({
              where: { id: order.warehouseId, organizationId },
            })) ?? (await ensureDefaultWarehouse(tx, organizationId));
        } else {
          warehouse = await ensureDefaultWarehouse(tx, organizationId);
        }

        const invoice = await tx.invoice.findFirst({
          where: {
            organizationId,
            orderId: order.id,
            status: { not: 'CANCELLED' },
          },
          orderBy: { issuedAt: 'desc' },
          select: { id: true, number: true, lines: true },
        });
        const taxRateByProduct = new Map<string, number>();
        if (invoice && Array.isArray(invoice.lines)) {
          for (const line of invoice.lines as Record<string, unknown>[]) {
            if (typeof line.productId === 'string' && typeof line.taxRate === 'number') {
              taxRateByProduct.set(line.productId, line.taxRate);
            }
          }
        }
        const products = await tx.product.findMany({
          where: {
            organizationId,
            id: { in: [...new Set(lines.map((l) => l.item.productId))] },
          },
          select: { id: true, taxRate: true, trackLots: true },
        });
        const productById = new Map(products.map((p) => [p.id, p]));

        const confirmedAt = new Date();
        const year = confirmedAt.getUTCFullYear();
        const counter = await tx.customerReturnCounter.upsert({
          where: { organizationId_year: { organizationId, year } },
          create: { organizationId, year, lastNumber: 1 },
          update: { lastNumber: { increment: 1 } },
        });
        const number = `RET-${year}-${String(counter.lastNumber).padStart(4, '0')}`;

        // Discounted HT per order line + this return's credit HT per
        // line (see class doc). With no discount this reduces to
        // qty x unitPrice exactly.
        const sortedOrderItems = [...order.items].sort((a, b) =>
          String(a.id).localeCompare(String(b.id)),
        );
        const grossByItem = new Map(
          sortedOrderItems.map((item) => [
            item.id,
            centsOf(item.unitPrice) * item.quantity,
          ]),
        );
        const orderDiscountCents = Math.min(
          [...grossByItem.values()].reduce((sum, cents) => sum + cents, 0),
          Math.max(
            0,
            centsOf(
              (order as { discountTotal?: unknown }).discountTotal ?? 0,
            ),
          ),
        );
        const discountAllocation = allocateProportionalCents(
          sortedOrderItems.map((item) => grossByItem.get(item.id) ?? 0),
          orderDiscountCents,
        );
        const discountedLineHtByItem = new Map(
          sortedOrderItems.map((item, index) => [
            item.id,
            (grossByItem.get(item.id) ?? 0) - discountAllocation[index],
          ]),
        );
        const creditHtByLineIndex = new Map<number, number>();
        const lineIndexesByItem = new Map<string, number[]>();
        lines.forEach((line, index) => {
          const indexes = lineIndexesByItem.get(line.item.id) ?? [];
          indexes.push(index);
          lineIndexesByItem.set(line.item.id, indexes);
        });
        for (const [orderItemId, indexes] of lineIndexesByItem) {
          const item = order.items.find((i) => i.id === orderItemId)!;
          const discountedLineHt =
            discountedLineHtByItem.get(orderItemId) ?? 0;
          const already = returnedByItem.get(orderItemId) ?? 0;
          const requested = requestedByItem.get(orderItemId) ?? 0;
          const cumulativeCredit = (qty: number) =>
            item.quantity > 0
              ? Math.round((discountedLineHt * qty) / item.quantity)
              : 0;
          const totalCreditCents =
            cumulativeCredit(already + requested) - cumulativeCredit(already);
          // Split across condition lines of the same item by quantity.
          const split = allocateProportionalCents(
            indexes.map((index) => lines[index].quantity),
            totalCreditCents,
          );
          indexes.forEach((index, i) =>
            creditHtByLineIndex.set(index, split[i]),
          );
        }

        let subtotalCents = 0;
        let tvaCents = 0;
        const itemRows = lines.map((line, lineIndex) => {
          const product = productById.get(line.item.productId);
          const taxRate =
            taxRateByProduct.get(line.item.productId) ??
            product?.taxRate ??
            20;
          const lineHtCents = creditHtByLineIndex.get(lineIndex) ?? 0;
          const lineTvaCents = Math.round((lineHtCents * taxRate) / 100);
          subtotalCents += lineHtCents;
          tvaCents += lineTvaCents;
          const lotAllocations =
            line.condition === 'RESELLABLE' && product?.trackLots
              ? apportionReturnLots({
                  soldAllocations:
                    (line.item.lotAllocations as LotAllocation[] | null) ??
                    null,
                  soldQuantity: line.item.quantity,
                  alreadyRestored: restoredByItem.get(line.item.id) ?? [],
                  quantity: line.quantity,
                  returnNumber: number,
                })
              : null;
          return {
            orderItemId: line.item.id,
            productId: line.item.productId,
            productName: line.item.productName,
            sku: line.item.sku,
            condition: line.condition,
            quantity: line.quantity,
            unitPrice: moneyString(line.item.unitPrice),
            costPrice: moneyString(line.item.costPrice ?? 0),
            taxRate,
            lineHt: moneyOfCents(lineHtCents),
            lineTva: moneyOfCents(lineTvaCents),
            lineTtc: moneyOfCents(lineHtCents + lineTvaCents),
            lotAllocations: lotAllocations as never,
            trackLots: Boolean(product?.trackLots),
          };
        });

        const ret = await tx.customerReturn.create({
          data: {
            organizationId,
            orderId: order.id,
            invoiceId: invoice?.id ?? null,
            customerId: order.customerId,
            customerName: order.customerName,
            warehouseId: warehouse.id,
            warehouseName: warehouse.name,
            number,
            status: 'CONFIRMED',
            reason: dto.reason?.trim() ? dto.reason.trim() : null,
            subtotalHt: moneyOfCents(subtotalCents),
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
            createdById: auth.userId,
            confirmedAt,
            items: {
              create: itemRows.map(({ trackLots: _trackLots, ...row }) => row),
            },
          },
          include: { items: true },
        });

        // Stock: resellable units go back on the shelf (level +
        // cached total + lots, same transaction); damaged units are
        // written off with a zero-quantity ledger row so the write-off
        // is visible without breaking Product.stock = SUM(levels)
        // (= SUM(lots) for lot-tracked products).
        for (const row of itemRows) {
          if (row.condition === 'RESELLABLE') {
            await incrementLevel(
              tx,
              organizationId,
              row.productId,
              warehouse.id,
              row.quantity,
            );
            await tx.product.updateMany({
              where: { id: row.productId, organizationId },
              data: { stock: { increment: row.quantity } },
            });
            if (row.trackLots) {
              await restoreAllocations(tx, {
                organizationId,
                productId: row.productId,
                warehouseId: warehouse.id,
                quantity: row.quantity,
                allocations: row.lotAllocations as LotAllocation[] | null,
              });
            }
          }
        }
        await tx.stockMovement.createMany({
          data: itemRows.map((row) => ({
            organizationId,
            productId: row.productId,
            warehouseId: warehouse.id,
            quantity: row.condition === 'RESELLABLE' ? row.quantity : 0,
            reason:
              row.condition === 'RESELLABLE'
                ? `Customer return ${number}`
                : `Customer return ${number} (damaged write-off, not restocked)`,
          })),
        });

        await this.audit.recordFor(
          auth,
          organizationId,
          'customer_return.create',
          'customer_return',
          ret.id,
          {
            number: ret.number,
            orderId: dto.orderId,
            totalTtc: moneyString(ret.totalTtc),
          },
          tx,
        );
        return ret;
      },
      { isolationLevel: 'Serializable' },
    );
    this.alerts.scheduleEvaluate(organizationId);
    const [view] = await this.withCreditScoped(organizationId, [
      created as never,
    ]);
    return view;
  }

  /**
   * Cancel (returns:cancel, ADMIN+): reverses the resellable
   * restock exactly once. Already-cancelled is an idempotent no-op.
   * When restocked units have since been sold/moved, the guarded
   * decrements fail and the whole cancel rolls back (the return
   * stays CONFIRMED) instead of driving stock negative.
   */
  async cancel(auth: AuthContext, id: string) {
    const organizationId = auth.organizationId;
    const { ret, cancelled } = await this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await tx.customerReturn.findFirst({
        where: { id, organizationId },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('Customer return not found.');
      if (existing.status === 'CANCELLED') {
        return { ret: existing, cancelled: false };
      }
      const { count } = await tx.customerReturn.updateMany({
        where: { id, organizationId, status: 'CONFIRMED' },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      if (count === 0) {
        return {
          ret: await tx.customerReturn.findFirstOrThrow({
            where: { id, organizationId },
            include: { items: true },
          }),
          cancelled: false,
        };
      }

      const warehouse = existing.warehouseId
        ? ((await tx.warehouse.findFirst({
            where: { id: existing.warehouseId, organizationId },
          })) ?? (await ensureDefaultWarehouse(tx, organizationId)))
        : await ensureDefaultWarehouse(tx, organizationId);
      const products =
        typeof tx.product.findMany === 'function'
          ? await tx.product.findMany({
              where: {
                organizationId,
                id: { in: existing.items.map((i) => i.productId) },
              },
              select: { id: true, trackLots: true },
            })
          : [];
      const trackLotsById = new Map(
        products.map((p: { id: string; trackLots?: boolean }) => [
          p.id,
          Boolean(p.trackLots),
        ]),
      );

      for (const item of existing.items) {
        if (item.condition !== 'RESELLABLE') continue;
        const taken = await decrementLevel(
          tx,
          organizationId,
          item.productId,
          warehouse.id,
          item.quantity,
        );
        if (!taken) {
          throw new BadRequestException(
            `Cannot cancel return ${existing.number}: ${item.quantity} restocked unit(s) of ` +
              `"${item.productName}" (${item.sku}) are no longer available in warehouse "${warehouse.name}".`,
          );
        }
        const { count: productCount } = await tx.product.updateMany({
          where: {
            id: item.productId,
            organizationId,
            stock: { gte: item.quantity },
          },
          data: { stock: { decrement: item.quantity } },
        });
        if (productCount === 0) {
          throw new BadRequestException(
            `Cannot cancel return ${existing.number}: restocked stock of "${item.productName}" (${item.sku}) is no longer available.`,
          );
        }
        if (trackLotsById.get(item.productId)) {
          await this.reverseLots(tx, {
            organizationId,
            productId: item.productId,
            warehouseId: warehouse.id,
            quantity: item.quantity,
            allocations:
              (item.lotAllocations as LotAllocation[] | null) ?? null,
            returnNumber: existing.number,
            productLabel: `"${item.productName}" (${item.sku})`,
          });
        }
      }
      await tx.stockMovement.createMany({
        data: existing.items.map((item) => ({
          organizationId,
          productId: item.productId,
          warehouseId: warehouse.id,
          quantity: item.condition === 'RESELLABLE' ? -item.quantity : 0,
          reason:
            item.condition === 'RESELLABLE'
              ? `Cancelled customer return ${existing.number}`
              : `Cancelled customer return ${existing.number} (damaged write-off reversed)`,
        })),
      });

      const cancelledRet = await tx.customerReturn.findFirstOrThrow({
        where: { id, organizationId },
        include: { items: true },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'customer_return.cancel',
        'customer_return',
        id,
        { number: cancelledRet.number, orderId: cancelledRet.orderId },
        tx,
      );
      return { ret: cancelledRet, cancelled: true };
    });
    if (cancelled) this.alerts.scheduleEvaluate(organizationId);
    const [view] = await this.withCreditScoped(organizationId, [ret as never]);
    return view;
  }

  /**
   * Take back exactly the lots a resellable line restored (matched
   * by lotNumber + expiry in the return warehouse, where identical
   * lots merge). Lines without recorded allocations (tracking was
   * enabled after the return, or imported data) fall back to the
   * LEGACY/return lot. Insufficient lot quantity aborts the cancel.
   */
  private async reverseLots(
    tx: TenantTx,
    input: {
      organizationId: string;
      productId: string;
      warehouseId: string;
      quantity: number;
      allocations: LotAllocation[] | null;
      returnNumber: string;
      productLabel: string;
    },
  ) {
    const allocations = (input.allocations ?? []).filter(
      (a) => a && a.quantity > 0,
    );
    const covered = allocations.reduce((sum, a) => sum + a.quantity, 0);
    const plan: { lotNumber: string; expiryDate: string | null; quantity: number }[] =
      allocations.map((a) => ({
        lotNumber: a.lotNumber,
        expiryDate: a.expiryDate ?? null,
        quantity: a.quantity,
      }));
    if (covered < input.quantity) {
      plan.push({
        lotNumber: input.returnNumber,
        expiryDate: null,
        quantity: input.quantity - covered,
      });
    }
    for (const step of plan) {
      const expiryDate = step.expiryDate ? new Date(step.expiryDate) : null;
      const lot = await tx.lot.findFirst({
        where: {
          organizationId: input.organizationId,
          productId: input.productId,
          warehouseId: input.warehouseId,
          lotNumber: step.lotNumber,
          expiryDate,
        },
      });
      const { count } = lot
        ? await tx.lot.updateMany({
            where: {
              id: lot.id,
              organizationId: input.organizationId,
              quantity: { gte: step.quantity },
            },
            data: { quantity: { decrement: step.quantity } },
          })
        : { count: 0 };
      if (count === 0) {
        throw new BadRequestException(
          `Cannot cancel return ${input.returnNumber}: lot "${step.lotNumber}" of ${input.productLabel} ` +
            `no longer holds ${step.quantity} unit(s) in this warehouse.`,
        );
      }
    }
  }

  async pdf(organizationId: string, id: string, locale: 'fr' | 'en' = 'fr') {
    const { row, view } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const found = await this.findInOrg(tx, organizationId, id);
        const [creditView] = await this.withCredit(tx, organizationId, [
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
}
