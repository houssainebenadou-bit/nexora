import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { isUniqueConstraintError } from '../common/common';

/**
 * Shared multi-warehouse stock primitives.
 *
 * INVARIANT: Product.stock (cached total) always equals
 * SUM(StockLevel.quantity) over the product's warehouses. Every stock
 * mutation updates the level row AND the cached total in the same
 * transaction, using conditional updateMany guards so concurrent
 * operations cannot drive either below zero.
 *
 * `db` is a Prisma client or transaction client (typed structurally so
 * unit tests can pass mocks without a generated client).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbClient = any;

export const DEFAULT_WAREHOUSE_NAME = 'Main warehouse';

export interface WarehouseRow {
  id: string;
  organizationId: string;
  name: string;
  code?: string | null;
  isDefault: boolean;
  archivedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Return the organization's default warehouse, creating it lazily when
 * the organization has none (organizations created before round 2, or
 * whose default was somehow lost). If warehouses exist but none is
 * flagged default, the oldest active one is promoted.
 */
export async function ensureDefaultWarehouse(
  db: DbClient,
  organizationId: string,
): Promise<WarehouseRow> {
  const existing = await db.warehouse.findFirst({
    where: { organizationId, isDefault: true, archivedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) return existing;

  const oldest = await db.warehouse.findFirst({
    where: { organizationId, archivedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (oldest) {
    return db.warehouse.update({
      where: { id: oldest.id },
      data: { isDefault: true },
    });
  }

  try {
    return await db.warehouse.create({
      data: {
        organizationId,
        name: DEFAULT_WAREHOUSE_NAME,
        isDefault: true,
      },
    });
  } catch (error) {
    // Concurrent lazy creation won the race on (organizationId, name).
    if (isUniqueConstraintError(error)) {
      const winner = await db.warehouse.findFirst({
        where: { organizationId, archivedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      if (winner) return winner;
    }
    throw error;
  }
}

/**
 * Resolve an optional warehouse id to a warehouse row of this tenant.
 * Cross-tenant ids look exactly like missing ids (404); archived
 * warehouses cannot receive or ship stock (400). No id = default.
 */
export async function resolveWarehouse(
  db: DbClient,
  organizationId: string,
  warehouseId?: string | null,
): Promise<WarehouseRow> {
  if (!warehouseId) return ensureDefaultWarehouse(db, organizationId);
  const warehouse = await db.warehouse.findFirst({
    where: { id: warehouseId, organizationId },
  });
  if (!warehouse) throw new NotFoundException('Warehouse not found.');
  if (warehouse.archivedAt) {
    throw new BadRequestException('Warehouse is archived.');
  }
  return warehouse;
}

/** Add `quantity` (> 0) to a warehouse level, creating the row if needed. */
export async function incrementLevel(
  db: DbClient,
  organizationId: string,
  productId: string,
  warehouseId: string,
  quantity: number,
): Promise<void> {
  await db.stockLevel.upsert({
    where: { productId_warehouseId: { productId, warehouseId } },
    create: { organizationId, productId, warehouseId, quantity },
    update: { quantity: { increment: quantity } },
  });
}

/**
 * Atomically take `quantity` (> 0) from a warehouse level.
 * Returns false when the level is missing or too small.
 */
export async function decrementLevel(
  db: DbClient,
  organizationId: string,
  productId: string,
  warehouseId: string,
  quantity: number,
): Promise<boolean> {
  const { count } = await db.stockLevel.updateMany({
    where: {
      organizationId,
      productId,
      warehouseId,
      quantity: { gte: quantity },
    },
    data: { quantity: { decrement: quantity } },
  });
  return count === 1;
}

/** Current level quantity (0 when the product has no row there yet). */
export async function levelQuantity(
  db: DbClient,
  productId: string,
  warehouseId: string,
): Promise<number> {
  const level = await db.stockLevel.findUnique({
    where: { productId_warehouseId: { productId, warehouseId } },
    select: { quantity: true },
  });
  return level?.quantity ?? 0;
}
