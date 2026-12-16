import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { moneyNumber, moneyString, roundMoney } from '../common/common';
import { EXPIRING_SOON_DAYS, daysUntilExpiry } from '../stock/lots';

export const ALERT_TYPES = [
  'LOW_STOCK',
  'DORMANT_PRODUCT',
  'SALES_DROP',
  'OVERDUE_INVOICE',
  'LOT_EXPIRING_SOON',
  'LOT_EXPIRED',
] as const;

interface DesiredAlert {
  type: string;
  severity: 'info' | 'warning' | 'critical';
  entityType: string | null;
  entityId: string | null;
  params: Record<string, unknown>;
}

function mondayUtc(date: Date): Date {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const dow = day.getUTCDay(); // 0 = Sunday
  const offset = dow === 0 ? 6 : dow - 1;
  return new Date(day.getTime() - offset * 24 * 60 * 60 * 1000);
}

/**
 * Smart alerts, stored as Notification rows keyed by
 * (organizationId, dedupeKey). evaluate() recomputes the desired alert
 * set from current data and reconciles: new alerts are created,
 * still-true alerts get fresh params (read state is preserved unless
 * the alert had resolved and re-triggers), and no-longer-true alerts
 * are resolved. It is idempotent and never throws, so it is safe to
 * call fire-and-forget after mutations and on dashboard/notification
 * reads.
 *
 * Params are language-neutral; the web UI renders fr/en text.
 */
@Injectable()
export class AlertsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Fire-and-forget evaluation after a mutation. */
  scheduleEvaluate(organizationId: string): void {
    void this.evaluate(organizationId).catch(() => undefined);
  }

  /**
   * Recompute alerts under the org's RLS scope. Callers already inside
   * PrismaService.withOrganization (dashboard summary, list below)
   * pass their `tx` so evaluation reuses it — nesting a second
   * transaction would deadlock on connection_limit=1 pooling.
   * scheduleEvaluate passes nothing and self-scopes.
   */
  async evaluate(
    organizationId: string,
    now: Date = new Date(),
    tx?: TenantTx,
  ): Promise<{ triggered: string[]; resolved: string[] }> {
    try {
      return tx
        ? await this.evaluateInner(organizationId, now, tx)
        : await this.prisma.withOrganization(organizationId, (scopedTx) =>
            this.evaluateInner(organizationId, now, scopedTx),
          );
    } catch {
      // Alerts must never fail the operation that triggered them.
      return { triggered: [], resolved: [] };
    }
  }

  private async evaluateInner(
    organizationId: string,
    now: Date,
    tx: TenantTx,
  ) {
    const dayMs = 24 * 60 * 60 * 1000;
    const dormantCutoff = new Date(now.getTime() - 30 * dayMs);
    const last7Start = new Date(now.getTime() - 7 * dayMs);
    const prev7Start = new Date(now.getTime() - 14 * dayMs);

    const expiringCutoff = new Date(
      now.getTime() + (EXPIRING_SOON_DAYS + 1) * dayMs,
    );
    const [products, lastMovements, recentOrders, overdueInvoices, existing, expiringLots] =
      await Promise.all([
        tx.product.findMany({
          where: { organizationId, archivedAt: null },
          select: {
            id: true,
            name: true,
            sku: true,
            stock: true,
            reorderLevel: true,
            createdAt: true,
          },
        }),
        tx.stockMovement.groupBy({
          by: ['productId'],
          where: { organizationId },
          _max: { createdAt: true },
        }),
        tx.salesOrder.findMany({
          where: {
            organizationId,
            status: 'CONFIRMED',
            createdAt: { gte: prev7Start },
          },
          select: { total: true, createdAt: true },
        }),
        tx.invoice.findMany({
          where: {
            organizationId,
            status: 'ISSUED',
            dueDate: { lt: now },
          },
          select: { id: true, number: true, totalTtc: true, dueDate: true },
        }),
        tx.notification.findMany({
          where: { organizationId },
          select: {
            id: true,
            dedupeKey: true,
            type: true,
            readAt: true,
            resolvedAt: true,
          },
        }),
        // Lots expiring within 30 days or already expired (only
        // while they still hold stock). Guarded so older mocks /
        // partial clients without the lot delegate degrade to none.
        typeof tx.lot?.findMany === 'function'
          ? tx.lot.findMany({
              where: {
                organizationId,
                quantity: { gt: 0 },
                expiryDate: { not: null, lt: expiringCutoff },
              },
              select: {
                id: true,
                productId: true,
                warehouseId: true,
                lotNumber: true,
                expiryDate: true,
                quantity: true,
                product: {
                  select: { name: true, sku: true, archivedAt: true },
                },
                warehouse: { select: { name: true } },
              },
            })
          : Promise.resolve([]),
      ]);

    const desired = new Map<string, DesiredAlert>();
    const lastMovementByProduct = new Map(
      lastMovements.map((m) => [m.productId, m._max.createdAt]),
    );

    for (const product of products) {
      if (product.stock <= product.reorderLevel) {
        desired.set(`low-stock:${product.id}`, {
          type: 'LOW_STOCK',
          severity: 'warning',
          entityType: 'product',
          entityId: product.id,
          params: {
            productId: product.id,
            name: product.name,
            sku: product.sku,
            stock: product.stock,
            reorderLevel: product.reorderLevel,
          },
        });
      }
      if (product.stock > 0) {
        const lastActivity =
          lastMovementByProduct.get(product.id) ?? product.createdAt;
        if (lastActivity && new Date(lastActivity) < dormantCutoff) {
          desired.set(`dormant:${product.id}`, {
            type: 'DORMANT_PRODUCT',
            severity: 'info',
            entityType: 'product',
            entityId: product.id,
            params: {
              productId: product.id,
              name: product.name,
              sku: product.sku,
              stock: product.stock,
              lastMovementAt: new Date(lastActivity).toISOString(),
            },
          });
        }
      }
    }

    let last7Revenue = 0;
    let prev7Revenue = 0;
    for (const order of recentOrders) {
      const amount = moneyNumber(order.total);
      if (new Date(order.createdAt) >= last7Start) last7Revenue += amount;
      else prev7Revenue += amount;
    }
    last7Revenue = roundMoney(last7Revenue);
    prev7Revenue = roundMoney(prev7Revenue);
    if (prev7Revenue >= 1000 && last7Revenue < prev7Revenue * 0.7) {
      const weekStart = mondayUtc(now).toISOString().slice(0, 10);
      desired.set(`sales-drop:${weekStart}`, {
        type: 'SALES_DROP',
        severity: 'warning',
        entityType: null,
        entityId: null,
        params: {
          last7Revenue,
          prev7Revenue,
          dropPct: roundMoney(
            ((prev7Revenue - last7Revenue) / prev7Revenue) * 100,
          ),
          weekStart,
        },
      });
    }

    for (const invoice of overdueInvoices) {
      desired.set(`overdue-invoice:${invoice.id}`, {
        type: 'OVERDUE_INVOICE',
        severity: 'critical',
        entityType: 'invoice',
        entityId: invoice.id,
        params: {
          invoiceId: invoice.id,
          number: invoice.number,
          totalTtc: moneyString(invoice.totalTtc),
          dueDate: new Date(invoice.dueDate).toISOString(),
        },
      });
    }

    for (const lot of expiringLots as {
      id: string;
      productId: string;
      warehouseId: string;
      lotNumber: string;
      expiryDate: Date | string;
      quantity: number;
      product?: { name: string; sku: string; archivedAt?: Date | null } | null;
      warehouse?: { name: string } | null;
    }[]) {
      if (lot.product?.archivedAt) continue;
      const days = daysUntilExpiry(lot.expiryDate, now);
      if (days === null || days > EXPIRING_SOON_DAYS) continue;
      const expired = days < 0;
      desired.set(`${expired ? 'lot-expired' : 'lot-expiring'}:${lot.id}`, {
        type: expired ? 'LOT_EXPIRED' : 'LOT_EXPIRING_SOON',
        severity: expired ? 'critical' : 'warning',
        entityType: 'lot',
        entityId: lot.id,
        params: {
          lotId: lot.id,
          productId: lot.productId,
          name: lot.product?.name ?? null,
          sku: lot.product?.sku ?? null,
          lotNumber: lot.lotNumber,
          expiryDate: new Date(lot.expiryDate).toISOString(),
          quantity: lot.quantity,
          warehouseId: lot.warehouseId,
          warehouseName: lot.warehouse?.name ?? null,
          daysUntilExpiry: days,
        },
      });
    }

    const existingByKey = new Map(existing.map((n) => [n.dedupeKey, n]));
    const triggered: string[] = [];
    for (const [dedupeKey, alert] of desired) {
      const prior = existingByKey.get(dedupeKey);
      await tx.notification.upsert({
        where: {
          organizationId_dedupeKey: { organizationId, dedupeKey },
        },
        create: {
          organizationId,
          type: alert.type,
          severity: alert.severity,
          entityType: alert.entityType,
          entityId: alert.entityId,
          dedupeKey,
          params: alert.params as never,
        },
        update: {
          type: alert.type,
          severity: alert.severity,
          entityType: alert.entityType,
          entityId: alert.entityId,
          params: alert.params as never,
          // Re-trigger after resolution: surface it as unread again.
          // A still-active alert keeps its read state.
          ...(prior?.resolvedAt ? { resolvedAt: null, readAt: null } : {}),
        },
      });
      triggered.push(dedupeKey);
    }

    const resolved: string[] = [];
    for (const notification of existing) {
      if (notification.resolvedAt) continue;
      if (!(ALERT_TYPES as readonly string[]).includes(notification.type)) {
        continue;
      }
      if (desired.has(notification.dedupeKey)) continue;
      await tx.notification.update({
        where: { id: notification.id },
        data: { resolvedAt: now },
      });
      resolved.push(notification.dedupeKey);
    }

    return { triggered, resolved };
  }

  async list(
    organizationId: string,
    options: { unreadOnly?: boolean; includeResolved?: boolean } = {},
  ) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      await this.evaluate(organizationId, new Date(), tx);
      const where = {
        organizationId,
        ...(options.includeResolved ? {} : { resolvedAt: null }),
        ...(options.unreadOnly ? { readAt: null } : {}),
      };
      const [notifications, unreadCount] = await Promise.all([
        tx.notification.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        tx.notification.count({
          where: { organizationId, resolvedAt: null, readAt: null },
        }),
      ]);
      return {
        notifications: notifications.map((n) => ({
          id: n.id,
          type: n.type,
          severity: n.severity,
          entityType: n.entityType,
          entityId: n.entityId,
          dedupeKey: n.dedupeKey,
          params: n.params,
          readAt: n.readAt,
          resolvedAt: n.resolvedAt,
          createdAt: n.createdAt,
        })),
        unreadCount,
      };
    });
  }

  async markRead(organizationId: string, id: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await tx.notification.findFirst({
        where: { id, organizationId },
      });
      if (!existing) throw new NotFoundException('Notification not found.');
      const notification = existing.readAt
        ? existing
        : await tx.notification.update({
            where: { id },
            data: { readAt: new Date() },
          });
      return {
        id: notification.id,
        type: notification.type,
        severity: notification.severity,
        entityType: notification.entityType,
        entityId: notification.entityId,
        dedupeKey: notification.dedupeKey,
        params: notification.params,
        readAt: notification.readAt,
        resolvedAt: notification.resolvedAt,
        createdAt: notification.createdAt,
      };
    });
  }

  async markAllRead(organizationId: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const { count } = await tx.notification.updateMany({
        where: { organizationId, resolvedAt: null, readAt: null },
        data: { readAt: new Date() },
      });
      return { updated: count };
    });
  }
}
