import { BadRequestException } from '@nestjs/common';
import { DbClient } from './stock-helpers';

/**
 * Expiry / lot tracking primitives (round 3).
 *
 * INVARIANT: for a product with trackLots=true,
 *   SUM(Lot.quantity for product+warehouse) = StockLevel.quantity
 * in every warehouse, at all times. Every stock path that moves a
 * level for a lot-tracked product also moves lots in the same
 * transaction, through the helpers here:
 *   - stock in (create/import/manual in/purchase receipt/count
 *     surplus/order cancel): addToLot / restoreAllocations
 *   - stock out (order/manual out): consumeFefo, expired lots BLOCK
 *   - transfer / count shortage: consumeFefo with allowExpired
 *     (relocating or writing off expired stock is legitimate; only
 *     selling / manually shipping expired stock is blocked)
 *
 * FEFO order: earliest expiry first, lots without expiry (LEGACY)
 * last, then earliest receivedAt. Expiry dates are date-only (stored
 * at UTC midnight): a lot is expired when its expiry date is before
 * today (UTC); it is still sellable ON its expiry date.
 *
 * `db` is a Prisma client or transaction client (structural typing so
 * unit tests can pass mocks without a generated client).
 */

export const LEGACY_LOT_NUMBER = 'LEGACY';
export const EXPIRING_SOON_DAYS = 30;

export interface LotRow {
  id: string;
  organizationId: string;
  productId: string;
  warehouseId: string;
  lotNumber: string;
  expiryDate: Date | string | null;
  quantity: number;
  receivedAt: Date | string;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface LotAllocation {
  lotId: string;
  lotNumber: string;
  expiryDate: string | null;
  quantity: number;
}

/** UTC-midnight date for `value`, or null when absent/invalid-flagged. */
export function normalizeExpiryDate(
  value: string | Date | null | undefined,
): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException('expiryDate is not a valid date.');
  }
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function utcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Whole days from today (UTC) until the expiry date; null = no expiry. */
export function daysUntilExpiry(
  expiryDate: Date | string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!expiryDate) return null;
  const expiry = new Date(expiryDate);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.round((utcDay(expiry) - utcDay(now)) / 86_400_000);
}

export function isExpiredLot(
  expiryDate: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  const days = daysUntilExpiry(expiryDate, now);
  return days !== null && days < 0;
}

export function lotView(lot: LotRow, now: Date = new Date()) {
  const days = daysUntilExpiry(lot.expiryDate, now);
  return {
    id: lot.id,
    organizationId: lot.organizationId,
    productId: lot.productId,
    warehouseId: lot.warehouseId,
    lotNumber: lot.lotNumber,
    expiryDate: lot.expiryDate ? new Date(lot.expiryDate).toISOString() : null,
    quantity: lot.quantity,
    receivedAt: lot.receivedAt,
    expired: days !== null && days < 0,
    expiringSoon: days !== null && days >= 0 && days <= EXPIRING_SOON_DAYS,
    daysUntilExpiry: days,
    createdAt: lot.createdAt,
    updatedAt: lot.updatedAt ?? lot.createdAt,
  };
}

/** FEFO comparator: expiry asc (nulls last), receivedAt asc, id asc. */
export function fefoSort(a: LotRow, b: LotRow): number {
  const ea = a.expiryDate ? new Date(a.expiryDate).getTime() : null;
  const eb = b.expiryDate ? new Date(b.expiryDate).getTime() : null;
  if (ea !== eb) {
    if (ea === null) return 1;
    if (eb === null) return -1;
    return ea - eb;
  }
  const ra = new Date(a.receivedAt).getTime();
  const rb = new Date(b.receivedAt).getTime();
  if (ra !== rb) return ra - rb;
  return String(a.id).localeCompare(String(b.id));
}

export interface AddLotInput {
  organizationId: string;
  productId: string;
  warehouseId: string;
  quantity: number;
  lotNumber?: string | null;
  expiryDate?: string | Date | null;
}

/**
 * Add stock to a lot, merging into the existing row with the same
 * (product, warehouse, lotNumber, expiryDate) when present. No lot
 * number given = the LEGACY lot (no expiry unless one is supplied).
 */
export async function addToLot(db: DbClient, input: AddLotInput) {
  if (input.quantity <= 0) return null;
  const lotNumber = input.lotNumber?.trim() || LEGACY_LOT_NUMBER;
  const expiryDate = normalizeExpiryDate(input.expiryDate);
  const existing = await db.lot.findFirst({
    where: {
      organizationId: input.organizationId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      lotNumber,
      expiryDate,
    },
  });
  if (existing) {
    return db.lot.update({
      where: { id: existing.id },
      data: { quantity: { increment: input.quantity } },
    });
  }
  return db.lot.create({
    data: {
      organizationId: input.organizationId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      lotNumber,
      expiryDate,
      quantity: input.quantity,
      receivedAt: new Date(),
    },
  });
}

export interface ConsumeFefoInput {
  organizationId: string;
  productId: string;
  warehouseId: string;
  quantity: number;
  /** For error messages. */
  productLabel?: string;
  /**
   * When false (default), consuming any expired quantity throws —
   * sales and manual out-movements. Transfers and stock-count
   * shortages pass true: relocating / writing off expired stock
   * must stay possible.
   */
  allowExpired?: boolean;
  now?: Date;
}

/**
 * Consume `quantity` FEFO from the lots of one product+warehouse.
 * The full allocation plan is validated (including the expired
 * block) BEFORE any lot is decremented, so a blocked sale changes
 * nothing. Returns the allocations (recorded on order lines so a
 * cancel can restore the original lots).
 */
export async function consumeFefo(
  db: DbClient,
  input: ConsumeFefoInput,
): Promise<LotAllocation[]> {
  if (input.quantity <= 0) return [];
  const now = input.now ?? new Date();
  const lots: LotRow[] = await db.lot.findMany({
    where: {
      organizationId: input.organizationId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      quantity: { gt: 0 },
    },
  });
  const sorted = [...lots].sort(fefoSort);
  const available = sorted.reduce((sum, lot) => sum + lot.quantity, 0);
  const label = input.productLabel ?? 'this product';
  if (available < input.quantity) {
    throw new BadRequestException(
      `Insufficient lot stock for ${label}: ${available} unit(s) in lots, ${input.quantity} requested.`,
    );
  }

  const plan: { lot: LotRow; quantity: number }[] = [];
  let remaining = input.quantity;
  for (const lot of sorted) {
    if (remaining === 0) break;
    const take = Math.min(lot.quantity, remaining);
    plan.push({ lot, quantity: take });
    remaining -= take;
  }

  if (!input.allowExpired) {
    const expired = plan.find((step) => isExpiredLot(step.lot.expiryDate, now));
    if (expired) {
      const expiry = new Date(expired.lot.expiryDate as Date)
        .toISOString()
        .slice(0, 10);
      throw new BadRequestException(
        `Expired lot "${expired.lot.lotNumber}" (expiry ${expiry}) for ${label} cannot be sold or shipped. ` +
          'Remove the expired stock first (stock count or manual adjustment after disposal), then retry.',
      );
    }
  }

  const allocations: LotAllocation[] = [];
  for (const step of plan) {
    const { count } = await db.lot.updateMany({
      where: {
        id: step.lot.id,
        organizationId: input.organizationId,
        quantity: { gte: step.quantity },
      },
      data: { quantity: { decrement: step.quantity } },
    });
    if (count === 0) {
      throw new BadRequestException(
        `Lot stock for ${label} changed concurrently; reload and retry.`,
      );
    }
    allocations.push({
      lotId: step.lot.id,
      lotNumber: step.lot.lotNumber,
      expiryDate: step.lot.expiryDate
        ? new Date(step.lot.expiryDate).toISOString()
        : null,
      quantity: step.quantity,
    });
  }
  return allocations;
}

/**
 * Restore previously consumed allocations (order cancel). Original
 * lot rows are incremented when they still exist; a missing lot is
 * recreated with its lotNumber/expiry. Any quantity not covered by
 * recorded allocations (pre-round-3 orders) goes to the LEGACY lot.
 */
export async function restoreAllocations(
  db: DbClient,
  input: {
    organizationId: string;
    productId: string;
    warehouseId: string;
    quantity: number;
    allocations?: LotAllocation[] | null;
  },
): Promise<void> {
  const allocations = (input.allocations ?? []).filter(
    (a) => a && typeof a.quantity === 'number' && a.quantity > 0,
  );
  let restored = 0;
  for (const allocation of allocations) {
    const take = Math.min(allocation.quantity, input.quantity - restored);
    if (take <= 0) break;
    let done = false;
    if (allocation.lotId) {
      const { count } = await db.lot.updateMany({
        where: {
          id: allocation.lotId,
          organizationId: input.organizationId,
          productId: input.productId,
          warehouseId: input.warehouseId,
        },
        data: { quantity: { increment: take } },
      });
      done = count === 1;
    }
    if (!done) {
      await addToLot(db, {
        organizationId: input.organizationId,
        productId: input.productId,
        warehouseId: input.warehouseId,
        quantity: take,
        lotNumber: allocation.lotNumber,
        expiryDate: allocation.expiryDate,
      });
    }
    restored += take;
  }
  if (restored < input.quantity) {
    await addToLot(db, {
      organizationId: input.organizationId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      quantity: input.quantity - restored,
    });
  }
}

/**
 * Reconcile lots with warehouse levels for one product (used when
 * trackLots is switched on): any level quantity not covered by lots
 * becomes a LEGACY lot. Existing lots are left untouched, so
 * re-enabling after a disable keeps the recorded expiries.
 */
export async function ensureLotsCoverLevels(
  db: DbClient,
  organizationId: string,
  productId: string,
): Promise<void> {
  const [levels, lots] = await Promise.all([
    db.stockLevel.findMany({
      where: { organizationId, productId },
      select: { warehouseId: true, quantity: true },
    }),
    db.lot.findMany({
      where: { organizationId, productId },
      select: { warehouseId: true, quantity: true },
    }),
  ]);
  const lotSumByWarehouse = new Map<string, number>();
  for (const lot of lots) {
    lotSumByWarehouse.set(
      lot.warehouseId,
      (lotSumByWarehouse.get(lot.warehouseId) ?? 0) + lot.quantity,
    );
  }
  for (const level of levels) {
    const covered = lotSumByWarehouse.get(level.warehouseId) ?? 0;
    if (level.quantity > covered) {
      await addToLot(db, {
        organizationId,
        productId,
        warehouseId: level.warehouseId,
        quantity: level.quantity - covered,
      });
    } else if (covered > level.quantity) {
      // Drift (e.g. stock moved while tracking was off): trim the
      // excess FEFO so the invariant holds again exactly.
      await consumeFefo(db, {
        organizationId,
        productId,
        warehouseId: level.warehouseId,
        quantity: covered - level.quantity,
        allowExpired: true,
      });
    }
  }
}
