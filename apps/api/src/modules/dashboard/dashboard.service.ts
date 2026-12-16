import { Injectable } from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { canSeeFinance, moneyNumber, Role, roundMoney } from '../common/common';
import { orderView } from '../orders/orders.service';
import { productView } from '../products/products.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  /**
   * Tenant-scoped dashboard aggregates. Archived products/customers are
   * excluded; revenue and the orders total count CONFIRMED orders only, net of
   * CONFIRMED customer returns (HT).
   * Money aggregates are numbers rounded to 2 decimals.
   */
  async summary(organizationId: string, tx?: TenantTx, role?: Role) {
    // Callers already inside withOrganization (AI context gathering)
    // pass their tx; nesting would deadlock on connection_limit=1.
    return tx
      ? this.summaryInner(organizationId, tx, role)
      : this.prisma.withOrganization(organizationId, (scopedTx) =>
          this.summaryInner(organizationId, scopedTx, role),
        );
  }

  private async summaryInner(organizationId: string, tx: TenantTx, role?: Role) {
    // Refresh smart alerts first (idempotent, never throws) so the
    // unread count below reflects current data.
    await this.alerts.evaluate(organizationId, new Date(), tx);
    const now = new Date();
    const start14 = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 13),
    );

    const [
      products,
      customers,
      confirmedOrders,
      movements14,
      recentOrders,
      recentMovements,
    ] = await Promise.all([
      tx.product.findMany({
        where: { organizationId, archivedAt: null },
        include: {
          category: { select: { id: true, name: true } },
          stockLevels: {
            select: {
              warehouseId: true,
              quantity: true,
              warehouse: { select: { name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      tx.customer.count({
        where: { organizationId, archivedAt: null },
      }),
      tx.salesOrder.aggregate({
        where: { organizationId, status: 'CONFIRMED' },
        _count: { _all: true },
        _sum: { total: true },
      }),
      tx.stockMovement.findMany({
        where: { organizationId, createdAt: { gte: start14 } },
        select: { quantity: true, createdAt: true },
      }),
      tx.salesOrder.findMany({
        where: { organizationId },
        include: { items: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      tx.stockMovement.findMany({
        where: { organizationId },
        include: {
          product: { select: { name: true } },
          warehouse: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    const lowStock = products
      .filter((p) => p.stock <= p.reorderLevel)
      .sort((a, b) => a.stock - b.stock);
    const inventoryValue = roundMoney(
      products.reduce((sum, p) => sum + moneyNumber(p.unitPrice) * p.stock, 0),
    );

    // 14 zero-filled UTC day buckets, oldest first.
    const buckets = new Map<string, { date: string; in: number; out: number }>();
    for (let i = 0; i < 14; i++) {
      const day = new Date(start14.getTime() + i * 24 * 60 * 60 * 1000);
      const date = day.toISOString().slice(0, 10);
      buckets.set(date, { date, in: 0, out: 0 });
    }
    for (const movement of movements14) {
      const date = new Date(movement.createdAt).toISOString().slice(0, 10);
      const bucket = buckets.get(date);
      if (!bucket) continue;
      if (movement.quantity > 0) bucket.in += movement.quantity;
      else bucket.out += -movement.quantity;
    }

    const byCategoryMap = new Map<
      string,
      { categoryId: string | null; name: string; products: number; stock: number; value: number }
    >();
    for (const product of products) {
      const key = product.categoryId ?? '__uncategorized__';
      const entry = byCategoryMap.get(key) ?? {
        categoryId: product.categoryId ?? null,
        // categoryId null identifies the uncategorized bucket; the web
        // UI can localise the label.
        name: product.category?.name ?? 'Uncategorized',
        products: 0,
        stock: 0,
        value: 0,
      };
      entry.products += 1;
      entry.stock += product.stock;
      entry.value = roundMoney(
        entry.value + moneyNumber(product.unitPrice) * product.stock,
      );
      byCategoryMap.set(key, entry);
    }

    // Round-2 extras, each guarded so a partial failure degrades to
    // zeros instead of breaking the whole dashboard.
    const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch {
        return fallback;
      }
    };
    const marginFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const [unreadNotifications, overdue, warehouseCount, marginOrders, returns30d, returnsAll] =
      await Promise.all([
        safe(
          () =>
            tx.notification.count({
              where: { organizationId, resolvedAt: null, readAt: null },
            }),
          0,
        ),
        safe(
          () =>
            tx.invoice.aggregate({
              where: {
                organizationId,
                status: 'ISSUED',
                dueDate: { lt: now },
              },
              _count: { _all: true },
              _sum: { totalTtc: true },
            }),
          { _count: { _all: 0 }, _sum: { totalTtc: null } },
        ),
        safe(
          () =>
            tx.warehouse.count({
              where: { organizationId, archivedAt: null },
            }),
          0,
        ),
        safe(
          () =>
            tx.salesOrder.findMany({
              where: {
                organizationId,
                status: 'CONFIRMED',
                // Same [now-30d, now] window as the margin report and
                // treasury 30-day presets.
                createdAt: { gte: marginFrom, lte: now },
              },
              select: {
                id: true,
                discountTotal: true,
                items: {
                  select: { quantity: true, lineTotal: true, costPrice: true },
                },
              },
            }),
          [] as never,
        ),
        safe(
          () =>
            tx.customerReturn.findMany({
              where: {
                organizationId,
                status: 'CONFIRMED',
                confirmedAt: { gte: marginFrom, lte: now },
              },
              select: {
                subtotalHt: true,
                items: {
                  select: { quantity: true, costPrice: true, condition: true },
                },
              },
            }),
          [] as never,
        ),
        safe(
          () =>
            tx.customerReturn.aggregate({
              where: { organizationId, status: 'CONFIRMED' },
              _sum: { subtotalHt: true },
            }),
          { _sum: { subtotalHt: null } },
        ),
      ]);
    let marginRevenueCents = 0;
    let marginCostCents = 0;
    for (const order of marginOrders) {
      // lineTotal is pre-discount; subtract the order's HT discount
      // (capped at the line gross, as invoicing/returns cap it) so
      // margin30d revenue matches order.total. totals.revenue above
      // already sums order.total — no discount adjustment there.
      let orderGrossCents = 0;
      for (const item of order.items) {
        orderGrossCents += Math.round(moneyNumber(item.lineTotal) * 100);
        marginCostCents +=
          Math.round(moneyNumber(item.costPrice ?? 0) * 100) * item.quantity;
      }
      const discountCents = Math.min(
        orderGrossCents,
        Math.max(
          0,
          Math.round(
            moneyNumber(
              (order as { discountTotal?: unknown }).discountTotal ?? 0,
            ) * 100,
          ),
        ),
      );
      marginRevenueCents += orderGrossCents - discountCents;
    }
    for (const ret of returns30d as Array<{
      subtotalHt: unknown;
      items: Array<{ quantity: number; costPrice: unknown; condition: string }>;
    }>) {
      marginRevenueCents -= Math.round(moneyNumber(ret.subtotalHt ?? 0) * 100);
      for (const item of ret.items) {
        if (item.condition === 'RESELLABLE') {
          marginCostCents -=
            Math.round(moneyNumber(item.costPrice ?? 0) * 100) * item.quantity;
        }
      }
    }
    const margin30d = {
      revenue: marginRevenueCents / 100,
      cost: marginCostCents / 100,
      margin: (marginRevenueCents - marginCostCents) / 100,
      marginPct:
        marginRevenueCents > 0
          ? roundMoney(
              ((marginRevenueCents - marginCostCents) / marginRevenueCents) *
                100,
            )
          : 0,
      orders: marginOrders.length,
    };
    const overdueInvoices = {
      count: overdue._count._all,
      amount: moneyNumber(overdue._sum.totalTtc ?? 0),
    };

    return {
      totals: {
        products: products.length,
        lowStock: lowStock.length,
        inventoryValue,
        customers,
        orders: confirmedOrders._count._all,
        revenue: roundMoney(moneyNumber(confirmedOrders._sum.total ?? 0) - moneyNumber((returnsAll as { _sum: { subtotalHt: unknown } })._sum.subtotalHt ?? 0)),
        warehouses: warehouseCount,
        unreadNotifications,
      },
      unreadNotifications,
      overdueInvoices,
      // VIEWER: margin block redacted entirely (cost-derived).
      margin30d: canSeeFinance(role) ? margin30d : null,
      warehouses: warehouseCount,
      movements14d: [...buckets.values()],
      byCategory: [...byCategoryMap.values()].sort((a, b) => b.value - a.value),
      lowStockProducts: lowStock.map((p) => productView(p as never, role)),
      recentOrders: recentOrders.map((o) => orderView(o as never, role)),
      recentMovements: recentMovements.map((m) => ({
        id: m.id,
        productId: m.productId,
        productName: m.product.name,
        quantity: m.quantity,
        reason: m.reason,
        warehouseId: m.warehouseId ?? null,
        warehouseName: m.warehouse?.name ?? null,
        createdAt: m.createdAt,
      })),
    };
  }
}
