import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  canSeeFinance,
  isUniqueConstraintError,
  moneyNumber,
  moneyString,
  normalizePagination,
  Page,
  Role,
  toPage,
} from '../common/common';
import { CreateOrderDto } from './orders.dto';
import {
  computeCustomerDiscountCents,
  customerDiscountLabel,
  moneyOfCents,
  resolveAndClaimPromo,
} from '../promos/promos.service';
import {
  decrementLevel,
  ensureDefaultWarehouse,
  incrementLevel,
  resolveWarehouse,
} from '../stock/stock-helpers';
import { LotAllocation, consumeFefo, restoreAllocations } from '../stock/lots';

/** Serialise an order with its items; money fields are 2-decimal strings. */
export function orderView(order: Record<string, unknown>, role?: Role) {
  const items = (order.items as Record<string, unknown>[] | undefined) ?? [];
  const discountCents = Math.round(
    moneyNumber(order.discountTotal ?? 0) * 100,
  );
  const totalCents = Math.round(moneyNumber(order.total) * 100);
  return {
    id: order.id,
    customerId: order.customerId,
    customerName: order.customerName,
    warehouseId: order.warehouseId ?? null,
    status: order.status,
    // HT total AFTER discount; subtotal is the pre-discount HT.
    total: moneyString(order.total),
    subtotal: moneyOfCents(totalCents + discountCents),
    discountTotal: moneyOfCents(discountCents),
    discountLabel: order.discountLabel ?? null,
    promoCodeId: order.promoCodeId ?? null,
    items: items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      unitPrice: moneyString(item.unitPrice),
      // VIEWER: line cost redacted (margin must not be derivable).
      costPrice: canSeeFinance(role)
        ? moneyString(item.costPrice ?? 0)
        : null,
      quantity: item.quantity,
      lineTotal: moneyString(item.lineTotal),
      lotAllocations: item.lotAllocations ?? null,
    })),
    createdAt: order.createdAt,
  };
}

/**
 * Canonical hash of an order-create payload, stored on the order so
 * an idempotency-key replay can be checked for content equality:
 * same key + same payload = replay (200), same key + DIFFERENT
 * payload = 409 instead of silently returning the original order.
 * Duplicate lines are merged and items sorted, promo codes are
 * case-insensitive (uppercased), absent warehouse/promo = null.
 */
export function orderPayloadHash(dto: CreateOrderDto): string {
  const merged = new Map<string, number>();
  for (const item of dto.items) {
    merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  }
  const canonical = {
    customerId: dto.customerId,
    warehouseId: dto.warehouseId ?? null,
    promoCode: dto.promoCode?.trim() ? dto.promoCode.trim().toUpperCase() : null,
    items: [...merged.entries()]
      .map(([productId, quantity]) => ({ productId, quantity }))
      .sort((a, b) => a.productId.localeCompare(b.productId)),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function assertReplayMatches(
  existing: Record<string, unknown>,
  dto: CreateOrderDto,
  payloadHash: string,
): void {
  const mismatch = () =>
    new ConflictException(
      'Idempotency key already used with a different payload.',
    );
  const storedHash = existing.idempotencyHash as string | null | undefined;
  if (storedHash) {
    if (storedHash !== payloadHash) throw mismatch();
    return;
  }
  // Legacy order without a stored hash: compare content directly.
  // (The promo CODE itself was never stored, only its presence via
  // promoCodeId, and an absent warehouse meant "default", so those
  // two compare by presence / only-when-specified.)
  if (existing.customerId !== dto.customerId) throw mismatch();
  if (dto.warehouseId && existing.warehouseId !== dto.warehouseId) {
    throw mismatch();
  }
  const hadPromo = Boolean(existing.promoCodeId);
  const hasPromo = Boolean(dto.promoCode?.trim());
  if (hadPromo !== hasPromo) throw mismatch();
  const merged = new Map<string, number>();
  for (const item of dto.items) {
    merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  }
  const existingItems = (existing.items as Record<string, unknown>[] | undefined) ?? [];
  if (existingItems.length !== merged.size) throw mismatch();
  for (const item of existingItems) {
    if (merged.get(item.productId as string) !== item.quantity) {
      throw mismatch();
    }
  }
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  async list(
    organizationId: string,
    status?: 'CONFIRMED' | 'CANCELLED',
    options: { limit?: number; offset?: number; role?: Role } = {},
  ): Promise<Page<ReturnType<typeof orderView>>> {
    const { limit, offset } = normalizePagination(options.limit, options.offset);
    const where = { organizationId, ...(status ? { status } : {}) };
    const { orders, total } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const orders = await tx.salesOrder.findMany({
          where,
          include: { items: true },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        });
        const total =
          typeof tx.salesOrder.count === 'function'
            ? await tx.salesOrder.count({ where })
            : offset + orders.length;
        return { orders, total };
      },
    );
    return toPage(
      orders.map((o) => orderView(o as never, options.role)),
      total,
      limit,
      offset,
    );
  }

  private async findByIdempotencyKey(
    tx: TenantTx,
    organizationId: string,
    key: string,
  ) {
    return tx.salesOrder.findFirst({
      where: { organizationId, idempotencyKey: key },
      include: { items: true },
    });
  }

  /**
   * Create a sales order in ONE transaction: duplicate lines are merged,
   * stock is taken from the fulfilment warehouse (default if absent)
   * with atomic conditional decrements on BOTH the warehouse level and
   * the cached product total (any insufficient item rolls the whole
   * order back), prices and costs are snapshotted, totals are computed
   * server-side in integer cents. An optional promo code (else the
   * customer's discountPercent) discounts the HT subtotal; total is
   * stored after discount with a discountTotal/discountLabel snapshot.
   * Replaying the same idempotencyKey
   * returns the existing order (replayed=true → HTTP 200) without
   * decrementing again.
   */
  async create(
    organizationId: string,
    dto: CreateOrderDto,
    auth?: AuthContext,
  ) {
    const payloadHash = orderPayloadHash(dto);
    try {
      const result = await this.prisma.withOrganization(organizationId, async (tx) => {
        const existing = await this.findByIdempotencyKey(
          tx,
          organizationId,
          dto.idempotencyKey,
        );
        if (existing) {
          assertReplayMatches(existing as never, dto, payloadHash);
          return { order: orderView(existing as never, auth?.role), replayed: true };
        }

        const merged = new Map<string, number>();
        for (const item of dto.items) {
          const quantity = (merged.get(item.productId) ?? 0) + item.quantity;
          if (quantity > 1_000_000) {
            throw new BadRequestException('Quantity is too large.');
          }
          merged.set(item.productId, quantity);
        }
        const lines = [...merged.entries()].map(([productId, quantity]) => ({
          productId,
          quantity,
        }));

        const customer = await tx.customer.findFirst({
          where: { id: dto.customerId, organizationId },
        });
        if (!customer) throw new NotFoundException('Customer not found.');
        if (customer.archivedAt) {
          throw new BadRequestException('Cannot create an order for an archived customer.');
        }
        const warehouse = await resolveWarehouse(
          tx,
          organizationId,
          dto.warehouseId,
        );

        const products = await tx.product.findMany({
          where: {
            organizationId,
            id: { in: lines.map((l) => l.productId) },
          },
        });
        const byId = new Map(products.map((p) => [p.id, p]));
        for (const line of lines) {
          const product = byId.get(line.productId);
          // Cross-tenant ids look exactly like missing ids.
          if (!product) throw new NotFoundException('Product not found.');
          if (product.archivedAt) {
            throw new BadRequestException(
              `Product "${product.name}" (${product.sku}) is archived and cannot be sold.`,
            );
          }
        }

        let totalCents = 0;
        const itemRows = lines.map((line) => {
          const product = byId.get(line.productId)!;
          const unitCents = Math.round(moneyNumber(product.unitPrice) * 100);
          const lineCents = unitCents * line.quantity;
          totalCents += lineCents;
          return {
            productId: product.id,
            productName: product.name,
            sku: product.sku,
            unitPrice: moneyString(product.unitPrice),
            costPrice: moneyString(product.costPrice ?? 0),
            quantity: line.quantity,
            lineTotal: (lineCents / 100).toFixed(2),
          };
        });

        // Discount (HT, on the pre-discount subtotal): an explicit
        // promo code is resolved and claimed inside this transaction
        // (conditional usedCount increment — see promos.service), so
        // any later failure rolls the claim back and an idempotency
        // replay can never claim twice. Without a code, the
        // customer's standing discountPercent applies. Never both.
        const subtotalCents = totalCents;
        let discountCents = 0;
        let discountLabel: string | null = null;
        let promoCodeId: string | null = null;
        const promoCode = dto.promoCode?.trim();
        if (promoCode) {
          const claimed = await resolveAndClaimPromo(tx as never, {
            organizationId,
            code: promoCode,
            customerId: customer.id,
            subtotalCents,
          });
          discountCents = claimed.discountCents;
          discountLabel = claimed.label;
          promoCodeId = claimed.promo.id;
        } else {
          discountCents = computeCustomerDiscountCents(
            (customer as { discountPercent?: unknown }).discountPercent,
            subtotalCents,
          );
          if (discountCents > 0) {
            discountLabel = customerDiscountLabel(
              (customer as { discountPercent?: unknown }).discountPercent,
            );
          }
        }

        const allocationsByProduct = new Map<string, LotAllocation[]>();
        for (const line of lines) {
          const product = byId.get(line.productId)!;
          const taken = await decrementLevel(
            tx,
            organizationId,
            line.productId,
            warehouse.id,
            line.quantity,
          );
          if (!taken) {
            throw new BadRequestException(
              `Insufficient stock for "${product.name}" (${product.sku}) in warehouse "${warehouse.name}".`,
            );
          }
          const { count } = await tx.product.updateMany({
            where: {
              id: line.productId,
              organizationId,
              archivedAt: null,
              stock: { gte: line.quantity },
            },
            data: { stock: { decrement: line.quantity } },
          });
          if (count === 0) {
            throw new BadRequestException(
              `Insufficient stock for "${product.name}" (${product.sku}).`,
            );
          }
          // Lot-tracked products consume FEFO in the fulfilment
          // warehouse; if FEFO would need expired quantity the whole
          // order is blocked (transaction rolls back).
          if ((product as { trackLots?: boolean }).trackLots) {
            allocationsByProduct.set(
              line.productId,
              await consumeFefo(tx, {
                organizationId,
                productId: line.productId,
                warehouseId: warehouse.id,
                quantity: line.quantity,
                productLabel: `"${product.name}" (${product.sku})`,
              }),
            );
          }
        }
        for (const row of itemRows) {
          const allocations = allocationsByProduct.get(row.productId);
          if (allocations) {
            (row as Record<string, unknown>).lotAllocations = allocations;
          }
        }

        const created = await tx.salesOrder.create({
          data: {
            organizationId,
            customerId: customer.id,
            customerName: customer.name,
            warehouseId: warehouse.id,
            status: 'CONFIRMED',
            // HT after discount; pre-discount subtotal is
            // total + discountTotal.
            total: moneyOfCents(subtotalCents - discountCents),
            discountTotal: moneyOfCents(discountCents),
            discountLabel,
            promoCodeId,
            idempotencyKey: dto.idempotencyKey,
            idempotencyHash: payloadHash,
            items: { create: itemRows },
          },
          include: { items: true },
        });

        await tx.stockMovement.createMany({
          data: lines.map((line) => ({
            organizationId,
            productId: line.productId,
            warehouseId: warehouse.id,
            quantity: -line.quantity,
            reason: `Sales order ${String(created.id).slice(0, 8)}`,
          })),
        });

        await this.audit.recordFor(auth, organizationId, 'order.create', 'sales_order', created.id, {
          customerId: dto.customerId,
          total: moneyString(created.total),
          discountTotal: moneyString(
            (created as { discountTotal?: unknown }).discountTotal ?? 0,
          ),
          discountLabel:
            (created as { discountLabel?: string | null }).discountLabel ?? null,
          promoCodeId:
            (created as { promoCodeId?: string | null }).promoCodeId ?? null,
          warehouseId: created.warehouseId ?? null,
        }, tx);
        return { order: orderView(created as never), replayed: false };
      });
      if (!result.replayed) this.alerts.scheduleEvaluate(organizationId);
      return result;
    } catch (error) {
      // Concurrent create with the same idempotency key won the race:
      // its transaction committed, ours rolled back (no double
      // decrement) — return the winner as a replay.
      if (isUniqueConstraintError(error)) {
        const winner = await this.prisma.withOrganization(
          organizationId,
          (tx) =>
            this.findByIdempotencyKey(tx, organizationId, dto.idempotencyKey),
        );
        if (winner) {
          assertReplayMatches(winner as never, dto, payloadHash);
          return { order: orderView(winner as never, auth?.role), replayed: true };
        }
      }
      throw error;
    }
  }

  /**
   * Cancel an order: stock is restored to the order's fulfilment
   * warehouse (default warehouse for pre-round-2 orders) atomically
   * with movement rows. Cancelling an already-cancelled order is a
   * no-op that returns the order unchanged (HTTP 200) — safe to retry.
   */
  async cancel(organizationId: string, id: string, auth?: AuthContext) {
    const { order, cancelled } = await this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await tx.salesOrder.findFirst({
        where: { id, organizationId },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('Order not found.');
      if (existing.status === 'CANCELLED') {
        return { order: existing, cancelled: false };
      }

      // A confirmed customer return already restocked part of this
      // order; cancelling now would restore the full sold quantity
      // a second time. Cancel the return(s) first.
      if (typeof tx.customerReturn?.findFirst === 'function') {
        const confirmedReturn = await tx.customerReturn.findFirst({
          where: { organizationId, orderId: id, status: 'CONFIRMED' },
          select: { number: true },
        });
        if (confirmedReturn) {
          throw new BadRequestException(
            `Order has a confirmed customer return (${confirmedReturn.number}); cancel the return before cancelling the order.`,
          );
        }
      }

      // Claim the transition atomically so a concurrent cancel cannot
      // restore stock twice.
      const { count } = await tx.salesOrder.updateMany({
        where: { id, organizationId, status: 'CONFIRMED' },
        data: { status: 'CANCELLED' },
      });
      if (count === 0) {
        return {
          order: await tx.salesOrder.findFirstOrThrow({
            where: { id, organizationId },
            include: { items: true },
          }),
          cancelled: false,
        };
      }

      // Restore the promo use exactly once: this point is only
      // reached by the caller that won the CONFIRMED -> CANCELLED
      // transition above, so a repeated/concurrent cancel (no-op
      // paths return earlier) cannot decrement twice. Guarded
      // usedCount > 0; a deleted promo has promoCodeId null (FK
      // SetNull) and nothing to restore.
      const promoCodeId = (existing as { promoCodeId?: string | null })
        .promoCodeId;
      if (
        promoCodeId &&
        typeof (tx as { promoCode?: { updateMany?: unknown } }).promoCode
          ?.updateMany === 'function'
      ) {
        await tx.promoCode.updateMany({
          where: { id: promoCodeId, organizationId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      }

      // Restore to the fulfilment warehouse even if it has since been
      // archived (the goods physically return there); fall back to the
      // default warehouse for pre-round-2 orders.
      const warehouse = existing.warehouseId
        ? ((await tx.warehouse.findFirst({
            where: { id: existing.warehouseId, organizationId },
          })) ?? (await ensureDefaultWarehouse(tx, organizationId)))
        : await ensureDefaultWarehouse(tx, organizationId);
      const cancelProducts =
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
        cancelProducts.map((p: { id: string; trackLots?: boolean }) => [
          p.id,
          Boolean(p.trackLots),
        ]),
      );
      for (const item of existing.items) {
        await incrementLevel(
          tx,
          organizationId,
          item.productId,
          warehouse.id,
          item.quantity,
        );
        await tx.product.updateMany({
          where: { id: item.productId, organizationId },
          data: { stock: { increment: item.quantity } },
        });
        // Restore the original lots consumed at sale time (recorded
        // allocations); pre-round-3 lines fall back to the LEGACY
        // lot. Skipped when tracking was since disabled (lots were
        // intentionally dropped with the flag).
        if (trackLotsById.get(item.productId)) {
          await restoreAllocations(tx, {
            organizationId,
            productId: item.productId,
            warehouseId: warehouse.id,
            quantity: item.quantity,
            allocations: (item as { lotAllocations?: LotAllocation[] | null })
              .lotAllocations,
          });
        }
      }
      await tx.stockMovement.createMany({
        data: existing.items.map((item) => ({
          organizationId,
          productId: item.productId,
          warehouseId: warehouse.id,
          quantity: item.quantity,
          reason: `Cancelled order ${String(id).slice(0, 8)}`,
        })),
      });

      await this.audit.recordFor(
        auth,
        organizationId,
        'order.cancel',
        'sales_order',
        id,
        null,
        tx,
      );
      return {
        order: await tx.salesOrder.findFirstOrThrow({
          where: { id, organizationId },
          include: { items: true },
        }),
        cancelled: true,
      };
    });
    if (cancelled) this.alerts.scheduleEvaluate(organizationId);
    return orderView(order as never);
  }
}
