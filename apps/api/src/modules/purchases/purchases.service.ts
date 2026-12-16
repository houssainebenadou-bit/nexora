import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  canSeeFinance,
  moneyNumber,
  moneyString,
  normalizePagination,
  Page,
  Role,
  toPage,
} from '../common/common';
import {
  CreatePurchaseOrderDto,
  PurchaseItemDto,
  PurchaseOrderStatus,
  ReceivePurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './purchases.dto';
import { DbClient, incrementLevel, resolveWarehouse } from '../stock/stock-helpers';
import { addToLot } from '../stock/lots';

/** Serialise a purchase order; money fields are 2-decimal strings. */
export function purchaseOrderView(order: Record<string, unknown>, role?: Role) {
  const items = (order.items as Record<string, unknown>[] | undefined) ?? [];
  return {
    id: order.id,
    organizationId: order.organizationId,
    supplierId: order.supplierId,
    supplierName: order.supplierName,
    status: order.status,
    // VIEWER: purchase totals/unit costs are cost data — redacted.
    total: canSeeFinance(role) ? moneyString(order.total) : null,
    createdById: order.createdById,
    approvedById: order.approvedById ?? null,
    items: items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      quantity: item.quantity,
      receivedQty: item.receivedQty ?? 0,
      unitCost: canSeeFinance(role) ? moneyString(item.unitCost) : null,
      lineTotal: canSeeFinance(role) ? moneyString(item.lineTotal) : null,
    })),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt ?? order.createdAt,
  };
}

/**
 * Procurement state machine:
 *   DRAFT --submit--> PENDING_APPROVAL --approve--> APPROVED
 *   APPROVED --receive(part)--> PARTIALLY_RECEIVED --receive(rest)--> RECEIVED
 *   DRAFT/PENDING_APPROVAL/APPROVED --cancel--> CANCELLED (nothing received)
 * Approval is four-eyes: the creator cannot approve their own order
 * unless they are the OWNER. Receipt updates warehouse level + cached
 * stock + weighted-average costPrice in one transaction.
 */
@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  async list(
    organizationId: string,
    status?: PurchaseOrderStatus,
    role?: Role,
    options: { limit?: number; offset?: number } = {},
  ): Promise<Page<ReturnType<typeof purchaseOrderView>>> {
    const { limit, offset } = normalizePagination(options.limit, options.offset);
    const where = { organizationId, ...(status ? { status } : {}) };
    const { orders, total } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const orders = await tx.purchaseOrder.findMany({
          where,
          include: { items: true },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        });
        const total =
          typeof tx.purchaseOrder.count === 'function'
            ? await tx.purchaseOrder.count({ where })
            : offset + orders.length;
        return { orders, total };
      },
    );
    return toPage(
      orders.map((o) => purchaseOrderView(o as never, role)),
      total,
      limit,
      offset,
    );
  }

  private async getInTx(
    tx: TenantTx,
    organizationId: string,
    id: string,
    role?: Role,
  ) {
    const order = await tx.purchaseOrder.findFirst({
      where: { id, organizationId },
      include: { items: true },
    });
    if (!order) throw new NotFoundException('Purchase order not found.');
    return purchaseOrderView(order as never, role);
  }

  async get(organizationId: string, id: string, role?: Role) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      this.getInTx(tx, organizationId, id, role),
    );
  }

  private async assertSupplier(
    db: DbClient,
    organizationId: string,
    supplierId: string,
  ) {
    const supplier = await db.supplier.findFirst({
      where: { id: supplierId, organizationId },
    });
    if (!supplier) throw new NotFoundException('Supplier not found.');
    if (supplier.archivedAt) {
      throw new BadRequestException(
        'Cannot create a purchase order for an archived supplier.',
      );
    }
    return supplier;
  }

  /**
   * Validate lines against the tenant catalogue, merge duplicates with
   * the same product + unit cost, snapshot name/sku, total in cents.
   */
  private async buildLines(
    db: DbClient,
    organizationId: string,
    items: PurchaseItemDto[],
  ) {
    const merged = new Map<string, PurchaseItemDto>();
    for (const item of items) {
      const key = `${item.productId}@${item.unitCost.toFixed(2)}`;
      const prior = merged.get(key);
      const quantity = (prior?.quantity ?? 0) + item.quantity;
      if (quantity > 1_000_000) {
        throw new BadRequestException('Quantity is too large.');
      }
      merged.set(key, { ...item, quantity });
    }
    const lines = [...merged.values()];
    const products = await db.product.findMany({
      where: {
        organizationId,
        id: { in: [...new Set(lines.map((l) => l.productId))] },
      },
    });
    const byId = new Map(products.map((p: { id: string }) => [p.id, p]));
    let totalCents = 0;
    const rows = lines.map((line) => {
      const product = byId.get(line.productId) as
        | { id: string; name: string; sku: string; archivedAt: Date | null }
        | undefined;
      if (!product) throw new NotFoundException('Product not found.');
      if (product.archivedAt) {
        throw new BadRequestException(
          `Product "${product.name}" (${product.sku}) is archived and cannot be purchased.`,
        );
      }
      const lineCents = Math.round(line.unitCost * 100) * line.quantity;
      totalCents += lineCents;
      return {
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        quantity: line.quantity,
        receivedQty: 0,
        unitCost: line.unitCost.toFixed(2),
        lineTotal: (lineCents / 100).toFixed(2),
      };
    });
    return { rows, total: (totalCents / 100).toFixed(2) };
  }

  async create(auth: AuthContext, dto: CreatePurchaseOrderDto) {
    const order = await this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const supplier = await this.assertSupplier(
        tx,
        auth.organizationId,
        dto.supplierId,
      );
      const { rows, total } = await this.buildLines(
        tx,
        auth.organizationId,
        dto.items,
      );
      const created = await tx.purchaseOrder.create({
        data: {
          organizationId: auth.organizationId,
          supplierId: supplier.id,
          supplierName: supplier.name,
          status: 'DRAFT',
          total,
          createdById: auth.userId,
          items: { create: rows },
        },
        include: { items: true },
      });
      await this.audit.recordFor(auth, auth.organizationId, 'purchase.create', 'purchase_order', created.id, {
        supplierId: dto.supplierId,
        total: moneyString(created.total),
      }, tx);
      return created;
    });
    this.alerts.scheduleEvaluate(auth.organizationId);
    return purchaseOrderView(order as never);
  }

  /** Only DRAFT orders can be edited. */
  async update(auth: AuthContext, id: string, dto: UpdatePurchaseOrderDto) {
    const order = await this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await tx.purchaseOrder.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('Purchase order not found.');
      if (existing.status !== 'DRAFT') {
        throw new BadRequestException(
          'Only draft purchase orders can be edited.',
        );
      }
      const data: Record<string, unknown> = {};
      if (dto.supplierId !== undefined) {
        const supplier = await this.assertSupplier(
          tx,
          auth.organizationId,
          dto.supplierId,
        );
        data.supplierId = supplier.id;
        data.supplierName = supplier.name;
      }
      if (dto.items !== undefined) {
        const { rows, total } = await this.buildLines(
          tx,
          auth.organizationId,
          dto.items,
        );
        await tx.purchaseOrderItem.deleteMany({
          where: { purchaseOrderId: id },
        });
        await tx.purchaseOrderItem.createMany({
          data: rows.map((row) => ({ ...row, purchaseOrderId: id })),
        });
        data.total = total;
      }
      if (Object.keys(data).length > 0) {
        await tx.purchaseOrder.update({ where: { id }, data });
      }
      const updated = await tx.purchaseOrder.findFirstOrThrow({
        where: { id, organizationId: auth.organizationId },
        include: { items: true },
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'purchase.update',
        'purchase_order',
        id,
        null,
        tx,
      );
      return updated;
    });
    this.alerts.scheduleEvaluate(auth.organizationId);
    return purchaseOrderView(order as never);
  }

  /** State transition inside the caller's org-scoped transaction. */
  private async transitionInTx(
    tx: TenantTx,
    auth: AuthContext,
    id: string,
    from: PurchaseOrderStatus[],
    to: PurchaseOrderStatus,
    action: string,
    extraData: Record<string, unknown> = {},
  ) {
    const existing = await tx.purchaseOrder.findFirst({
      where: { id, organizationId: auth.organizationId },
      include: { items: true },
    });
    if (!existing) throw new NotFoundException('Purchase order not found.');
    if (!from.includes(existing.status as PurchaseOrderStatus)) {
      throw new BadRequestException(
        `Purchase order is ${existing.status}; this action requires ${from.join(' or ')}.`,
      );
    }
    const { count } = await tx.purchaseOrder.updateMany({
      where: { id, organizationId: auth.organizationId, status: existing.status },
      data: { status: to, ...extraData },
    });
    if (count === 0) {
      throw new BadRequestException(
        'Purchase order changed concurrently; reload and retry.',
      );
    }
    await this.audit.recordFor(auth, auth.organizationId, action, 'purchase_order', id, {
      from: existing.status,
      to,
    }, tx);
    return this.getInTx(tx, auth.organizationId, id);
  }

  async submit(auth: AuthContext, id: string) {
    const view = await this.prisma.withOrganization(
      auth.organizationId,
      (tx) =>
        this.transitionInTx(tx, auth, id, ['DRAFT'], 'PENDING_APPROVAL', 'purchase.submit'),
    );
    this.alerts.scheduleEvaluate(auth.organizationId);
    return view;
  }

  async approve(auth: AuthContext, id: string) {
    const view = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const existing = await tx.purchaseOrder.findFirst({
          where: { id, organizationId: auth.organizationId },
          select: { id: true, status: true, createdById: true },
        });
        if (!existing) throw new NotFoundException('Purchase order not found.');
        if (existing.status !== 'PENDING_APPROVAL') {
          throw new BadRequestException(
            `Purchase order is ${existing.status}; only PENDING_APPROVAL orders can be approved.`,
          );
        }
        if (existing.createdById === auth.userId && auth.role !== 'OWNER') {
          throw new ForbiddenException(
            'You cannot approve your own purchase order; another approver is required.',
          );
        }
        return this.transitionInTx(tx, auth, id, ['PENDING_APPROVAL'], 'APPROVED', 'purchase.approve', {
          approvedById: auth.userId,
        });
      },
    );
    this.alerts.scheduleEvaluate(auth.organizationId);
    return view;
  }

  async cancel(auth: AuthContext, id: string) {
    const { view, transitioned } = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const existing = await tx.purchaseOrder.findFirst({
          where: { id, organizationId: auth.organizationId },
          include: { items: true },
        });
        if (!existing) throw new NotFoundException('Purchase order not found.');
        if (existing.status === 'CANCELLED') {
          return {
            view: purchaseOrderView(existing as never),
            transitioned: false,
          };
        }
        if (existing.items.some((item) => item.receivedQty > 0)) {
          throw new BadRequestException(
            'Cannot cancel a purchase order that has already received stock.',
          );
        }
        const view = await this.transitionInTx(
          tx,
          auth,
          id,
          ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'],
          'CANCELLED',
          'purchase.cancel',
        );
        return { view, transitioned: true };
      },
    );
    if (transitioned) this.alerts.scheduleEvaluate(auth.organizationId);
    return view;
  }

  /**
   * Receive goods (partial allowed) into a warehouse: level + cached
   * stock + weighted-average costPrice + ledger, one transaction.
   * WAC = (oldStock*oldCost + qty*unitCost) / (oldStock+qty), 2dp,
   * computed in integer cents.
   */
  async receive(auth: AuthContext, id: string, dto: ReceivePurchaseOrderDto) {
    const order = await this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await tx.purchaseOrder.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('Purchase order not found.');
      if (
        existing.status !== 'APPROVED' &&
        existing.status !== 'PARTIALLY_RECEIVED'
      ) {
        throw new BadRequestException(
          `Purchase order is ${existing.status}; only APPROVED or PARTIALLY_RECEIVED orders can be received.`,
        );
      }
      const warehouse = await resolveWarehouse(
        tx,
        auth.organizationId,
        dto.warehouseId,
      );

      // Lines for the same item but different lots stay separate so
      // each lot is created with its own number/expiry.
      interface ReceiveLine {
        itemId: string;
        quantity: number;
        lotNumber?: string;
        expiryDate?: string;
      }
      const mergedByKey = new Map<string, ReceiveLine>();
      for (const line of dto.lines) {
        const key = `${line.itemId}|${line.lotNumber ?? ''}|${line.expiryDate ?? ''}`;
        const prior = mergedByKey.get(key);
        if (prior) prior.quantity += line.quantity;
        else mergedByKey.set(key, { ...line });
      }
      const receiveLines = [...mergedByKey.values()];
      const merged = new Map<string, number>();
      for (const line of receiveLines) {
        merged.set(line.itemId, (merged.get(line.itemId) ?? 0) + line.quantity);
      }
      const itemById = new Map(existing.items.map((i) => [i.id, i]));
      for (const [itemId, quantity] of merged) {
        const item = itemById.get(itemId);
        if (!item) throw new NotFoundException('Purchase order item not found.');
        if (item.receivedQty + quantity > item.quantity) {
          throw new BadRequestException(
            `Cannot receive ${quantity} of "${item.productName}": only ${item.quantity - item.receivedQty} remaining.`,
          );
        }
      }

      for (const receiveLine of receiveLines) {
        const { itemId, quantity } = receiveLine;
        const item = itemById.get(itemId)!;
        const product = await tx.product.findFirst({
          where: { id: item.productId, organizationId: auth.organizationId },
          select: { id: true, stock: true, costPrice: true, trackLots: true },
        });
        if (!product) throw new NotFoundException('Product not found.');

        const oldStock = product.stock;
        const oldCostCents = Math.round(moneyNumber(product.costPrice) * 100);
        const unitCostCents = Math.round(moneyNumber(item.unitCost) * 100);
        const newStock = oldStock + quantity;
        const newCostCents =
          newStock > 0
            ? Math.round(
                (oldStock * oldCostCents + quantity * unitCostCents) /
                  newStock,
              )
            : unitCostCents;

        await incrementLevel(
          tx,
          auth.organizationId,
          item.productId,
          warehouse.id,
          quantity,
        );
        await tx.product.updateMany({
          where: { id: item.productId, organizationId: auth.organizationId },
          data: {
            stock: { increment: quantity },
            costPrice: (newCostCents / 100).toFixed(2),
          },
        });
        await tx.purchaseOrderItem.update({
          where: { id: itemId },
          data: { receivedQty: { increment: quantity } },
        });
        await tx.stockMovement.create({
          data: {
            organizationId: auth.organizationId,
            productId: item.productId,
            warehouseId: warehouse.id,
            quantity,
            reason: `Purchase receipt PO ${String(id).slice(0, 8)}`,
          },
        });
        // Lot-tracked products: received stock lands in the named
        // lot (LEGACY/no-expiry when the line gives none).
        if ((product as { trackLots?: boolean }).trackLots) {
          await addToLot(tx, {
            organizationId: auth.organizationId,
            productId: item.productId,
            warehouseId: warehouse.id,
            quantity,
            lotNumber: receiveLine.lotNumber,
            expiryDate: receiveLine.expiryDate,
          });
        }
        // Dated receipt ledger for the treasury cash estimate.
        if (typeof tx.purchaseReceipt?.create === 'function') {
          await tx.purchaseReceipt.create({
            data: {
              organizationId: auth.organizationId,
              purchaseOrderId: id,
              productId: item.productId,
              warehouseId: warehouse.id,
              quantity,
              unitCost: moneyString(item.unitCost),
              total: ((unitCostCents * quantity) / 100).toFixed(2),
            },
          });
        }
      }

      const fullyReceived = existing.items.every(
        (item) =>
          item.receivedQty + (merged.get(item.id) ?? 0) >= item.quantity,
      );
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          status: fullyReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED',
        },
      });

      const received = await tx.purchaseOrder.findFirstOrThrow({
        where: { id, organizationId: auth.organizationId },
        include: { items: true },
      });
      await this.audit.recordFor(auth, auth.organizationId, 'purchase.receive', 'purchase_order', id, {
        lines: dto.lines.length,
        status: received.status,
      }, tx);
      return received;
    });
    this.alerts.scheduleEvaluate(auth.organizationId);
    return purchaseOrderView(order as never);
  }
}
