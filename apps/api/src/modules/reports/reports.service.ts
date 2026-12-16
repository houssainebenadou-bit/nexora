import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { moneyNumber, roundMoney } from '../common/common';
import { MarginReportDto } from './reports.dto';
import { parsePeriodEnd } from '../expenses/expenses.service';
import { allocateProportionalCents } from '../promos/promos.service';

interface MarginBucket {
  revenueCents: number;
  costCents: number;
  orders: Set<string>;
}

function bucketView(bucket: MarginBucket) {
  const revenue = bucket.revenueCents / 100;
  const cost = bucket.costCents / 100;
  const margin = (bucket.revenueCents - bucket.costCents) / 100;
  return {
    revenue: roundMoney(revenue),
    cost: roundMoney(cost),
    margin: roundMoney(margin),
    marginPct:
      bucket.revenueCents > 0
        ? roundMoney((margin / revenue) * 100)
        : 0,
    orders: bucket.orders.size,
  };
}

const newBucket = (): MarginBucket => ({
  revenueCents: 0,
  costCents: 0,
  orders: new Set(),
});

/**
 * Margin reporting from CONFIRMED orders. Revenue is the snapshotted
 * lineTotal NET of the order discount: lineTotal is pre-discount, so
 * discountTotal (HT magnitude; SalesOrder.total is already after
 * discount) is allocated over lines proportionally to line gross —
 * the same largest-remainder, item-id-sorted allocation invoices and
 * return credits use, so a discounted sale and its later return net
 * symmetrically in every bucket (totals/customer/day/category).
 * Cost is quantity * the costPrice snapshot taken at sale
 * time, so later cost changes never rewrite history. Category grouping
 * uses the product's CURRENT category (documented behaviour: category
 * is not snapshotted on order items); uncategorized products fall in a
 * categoryId=null bucket.
 *
 * Customer returns (CONFIRMED) are booked in the period of their
 * confirmation date, not the original sale date: revenue falls by the
 * return line HT, and cost falls only for RESELLABLE lines (units
 * back on the shelf recover their cost; DAMAGED units are written
 * off, so their cost stays in COGS). A cancelled return contributes
 * nothing. The `returns` block reports the period's return totals
 * separately; every bucket above is already net of them.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async margin(organizationId: string, query: MarginReportDto) {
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

    // Tenant reads under the org RLS scope; the aggregation below
    // is pure computation and stays outside the transaction.
    const [orders, customerReturns] =
      await this.prisma.withOrganization(organizationId, (tx) =>
        Promise.all([
          tx.salesOrder.findMany({
            where: {
              organizationId,
              status: 'CONFIRMED',
              createdAt: { gte: from, lte: to },
            },
            include: {
              items: {
                include: {
                  product: {
                    select: {
                      categoryId: true,
                      category: { select: { id: true, name: true } },
                    },
                  },
                },
              },
            },
            orderBy: { createdAt: 'asc' },
          }),
          typeof tx.customerReturn?.findMany === 'function'
            ? tx.customerReturn.findMany({
                where: {
                  organizationId,
                  status: 'CONFIRMED',
                  confirmedAt: { gte: from, lte: to },
                },
                include: {
                  items: {
                    include: {
                      product: {
                        select: {
                          categoryId: true,
                          category: { select: { id: true, name: true } },
                        },
                      },
                    },
                  },
                },
                orderBy: { confirmedAt: 'asc' },
              })
            : Promise.resolve([]),
        ]),
      );

    const totals = newBucket();
    const byCustomerMap = new Map<
      string,
      MarginBucket & { customerId: string; customerName: string }
    >();
    const byCategoryMap = new Map<
      string,
      MarginBucket & { categoryId: string | null; categoryName: string }
    >();
    const byDayMap = new Map<string, MarginBucket>();

    // Zero-filled UTC day buckets across the period.
    const firstDay = Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth(),
      from.getUTCDate(),
    );
    const lastDay = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
    for (
      let t = firstDay;
      t <= lastDay;
      t += 24 * 60 * 60 * 1000
    ) {
      byDayMap.set(new Date(t).toISOString().slice(0, 10), newBucket());
    }

    for (const order of orders) {
      const customerBucket =
        byCustomerMap.get(order.customerId) ??
        Object.assign(newBucket(), {
          customerId: order.customerId,
          customerName: order.customerName,
        });
      customerBucket.customerName = order.customerName;
      byCustomerMap.set(order.customerId, customerBucket);
      const dayKey = new Date(order.createdAt).toISOString().slice(0, 10);
      const dayBucket = byDayMap.get(dayKey) ?? newBucket();
      byDayMap.set(dayKey, dayBucket);

      for (const bucket of [totals, customerBucket, dayBucket]) {
        bucket.orders.add(order.id);
      }

      // Net-of-discount revenue per line (see class doc). Allocation
      // parts sum exactly to the capped discount, so totals/customer/
      // day revenue = Σ lineTotal − discountTotal (= order.total).
      const grossCents = order.items.map((item) =>
        Math.round(moneyNumber(item.lineTotal) * 100),
      );
      const discountCents = Math.min(
        grossCents.reduce((sum, cents) => sum + cents, 0),
        Math.max(
          0,
          Math.round(
            moneyNumber(
              (order as { discountTotal?: unknown }).discountTotal ?? 0,
            ) * 100,
          ),
        ),
      );
      const sortedIndexes = order.items
        .map((item, index) => ({ id: String(item.id ?? ''), index }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const allocation = allocateProportionalCents(
        sortedIndexes.map(({ index }) => grossCents[index]),
        discountCents,
      );
      const discountByIndex = new Map(
        sortedIndexes.map(({ index }, position) => [
          index,
          allocation[position],
        ]),
      );

      order.items.forEach((item, index) => {
        const revenueCents = grossCents[index] - (discountByIndex.get(index) ?? 0);
        const costCents =
          Math.round(moneyNumber(item.costPrice ?? 0) * 100) * item.quantity;
        const categoryId = item.product?.categoryId ?? null;
        const categoryKey = categoryId ?? '__uncategorized__';
        const categoryBucket =
          byCategoryMap.get(categoryKey) ??
          Object.assign(newBucket(), {
            categoryId,
            categoryName: item.product?.category?.name ?? 'Uncategorized',
          });
        byCategoryMap.set(categoryKey, categoryBucket);
        categoryBucket.orders.add(order.id);

        for (const bucket of [totals, customerBucket, dayBucket, categoryBucket]) {
          bucket.revenueCents += revenueCents;
          bucket.costCents += costCents;
        }
      });
    }

    let returnsHtCents = 0;
    let returnsTtcCents = 0;
    let returnsCostRecoveredCents = 0;
    for (const ret of customerReturns) {
      returnsHtCents += Math.round(moneyNumber(ret.subtotalHt) * 100);
      returnsTtcCents += Math.round(moneyNumber(ret.totalTtc) * 100);
      const customerBucket =
        byCustomerMap.get(ret.customerId) ??
        Object.assign(newBucket(), {
          customerId: ret.customerId,
          customerName: ret.customerName,
        });
      byCustomerMap.set(ret.customerId, customerBucket);
      const dayKey = new Date(ret.confirmedAt ?? ret.createdAt)
        .toISOString()
        .slice(0, 10);
      const dayBucket = byDayMap.get(dayKey) ?? newBucket();
      byDayMap.set(dayKey, dayBucket);
      for (const item of ret.items ?? []) {
        const revenueCents = Math.round(moneyNumber(item.lineHt) * 100);
        const costCents =
          item.condition === 'DAMAGED'
            ? 0
            : Math.round(moneyNumber(item.costPrice ?? 0) * 100) *
              item.quantity;
        returnsCostRecoveredCents += costCents;
        const categoryId = item.product?.categoryId ?? null;
        const categoryKey = categoryId ?? '__uncategorized__';
        const categoryBucket =
          byCategoryMap.get(categoryKey) ??
          Object.assign(newBucket(), {
            categoryId,
            categoryName: item.product?.category?.name ?? 'Uncategorized',
          });
        byCategoryMap.set(categoryKey, categoryBucket);
        for (const bucket of [totals, customerBucket, dayBucket, categoryBucket]) {
          bucket.revenueCents -= revenueCents;
          bucket.costCents -= costCents;
        }
      }
    }

    return {
      period: { from: from.toISOString(), to: to.toISOString() },
      returns: {
        count: customerReturns.length,
        revenueHt: roundMoney(returnsHtCents / 100),
        totalTtc: roundMoney(returnsTtcCents / 100),
        costRecovered: roundMoney(returnsCostRecoveredCents / 100),
      },
      totals: bucketView(totals),
      byCustomer: [...byCustomerMap.values()]
        .map((b) => ({
          customerId: b.customerId,
          customerName: b.customerName,
          ...bucketView(b),
        }))
        .sort((a, b) => b.revenue - a.revenue),
      byCategory: [...byCategoryMap.values()]
        .map((b) => ({
          categoryId: b.categoryId,
          categoryName: b.categoryName,
          ...bucketView(b),
        }))
        .sort((a, b) => b.revenue - a.revenue),
      byDay: [...byDayMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, b]) => {
          const view = bucketView(b);
          return {
            date,
            revenue: view.revenue,
            cost: view.cost,
            margin: view.margin,
          };
        }),
    };
  }
}
