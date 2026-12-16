/** Customer-return creation: validation, discounted credit math,
 * restock and lot restoration in one serializable transaction
 * (split from returns.service.ts). */
import { AuthContext, isUniqueConstraintError, moneyString } from '../common/common';
import { LotAllocation, restoreAllocations } from '../stock/lots';
import { allocateProportionalCents } from '../promos/promos.service';
import { CreateCustomerReturnDto, ReturnCondition } from './returns.dto';
import { ensureDefaultWarehouse, incrementLevel, resolveWarehouse } from '../stock/stock-helpers';
import { apportionReturnLots } from './apportion';
import { ReturnsDeps } from './deps';
import { withCreditScoped } from './queries';
import { centsOf, moneyOfCents } from './views';
import { BadRequestException, NotFoundException } from '@nestjs/common';

export async function createReturn(deps: ReturnsDeps, auth: AuthContext, dto: CreateCustomerReturnDto) {
  // One retry: a concurrent first-return-of-the-year can race the
  // counter row creation (P2002) or serializable snapshot (P2034).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await createReturnOnce(deps, auth, dto);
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

async function createReturnOnce(deps: ReturnsDeps, auth: AuthContext, dto: CreateCustomerReturnDto) {
  const organizationId = auth.organizationId;
  const created = await deps.prisma.withOrganization(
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

      await deps.audit.recordFor(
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
  deps.alerts.scheduleEvaluate(organizationId);
  const [view] = await withCreditScoped(deps, organizationId, [
    created as never,
  ]);
  return view;
}
