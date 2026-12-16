/** Customer-return cancellation and lot reversal
 * (split from returns.service.ts). */
import { TenantTx } from '../../prisma/prisma.service';
import { AuthContext } from '../common/common';
import { LotAllocation } from '../stock/lots';
import { decrementLevel, ensureDefaultWarehouse } from '../stock/stock-helpers';
import { ReturnsDeps } from './deps';
import { withCreditScoped } from './queries';
import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * Cancel (returns:cancel, ADMIN+): reverses the resellable
 * restock exactly once. Already-cancelled is an idempotent no-op.
 * When restocked units have since been sold/moved, the guarded
 * decrements fail and the whole cancel rolls back (the return
 * stays CONFIRMED) instead of driving stock negative.
 */
export async function cancelReturn(deps: ReturnsDeps, auth: AuthContext, id: string) {
  const organizationId = auth.organizationId;
  const { ret, cancelled } = await deps.prisma.withOrganization(organizationId, async (tx) => {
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
        await reverseReturnLots(tx, {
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
    await deps.audit.recordFor(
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
  if (cancelled) deps.alerts.scheduleEvaluate(organizationId);
  const [view] = await withCreditScoped(deps, organizationId, [ret as never]);
  return view;
}

/**
 * Take back exactly the lots a resellable line restored (matched
 * by lotNumber + expiry in the return warehouse, where identical
 * lots merge). Lines without recorded allocations (tracking was
 * enabled after the return, or imported data) fall back to the
 * LEGACY/return lot. Insufficient lot quantity aborts the cancel.
 */

async function reverseReturnLots(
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
