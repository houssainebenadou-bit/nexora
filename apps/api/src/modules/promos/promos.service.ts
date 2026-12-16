import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  isUniqueConstraintError,
  moneyNumber,
  moneyString,
} from '../common/common';
import { CreatePromoDto, PromoType, UpdatePromoDto } from './promos.dto';

/**
 * Promo codes + standing customer pricing (v0.6.0 item 14).
 *
 * Money rules (integer cents throughout, HT everywhere):
 * - A promo discount is computed on the pre-discount HT subtotal:
 *   PERCENT = round(subtotal * value / 100) with value in [0, 90];
 *   FIXED = min(value, subtotal) — a code can zero an order, never
 *   make it negative.
 * - With no promo code, Customer.discountPercent (0-90) applies the
 *   same way. A promo code always wins over customer pricing (they
 *   never stack).
 * - SalesOrder.total is HT AFTER discount; discountTotal/discountLabel
 *   snapshot the magnitude + wording, so history survives promo edits.
 * - Invoices/returns allocate the order discount over lines with
 *   allocateProportionalCents (largest remainder) and charge TVA on
 *   the discounted HT per line.
 *
 * Order-time failures are 400 with a machine-readable `code` in the
 * body (PROMO_NOT_FOUND, PROMO_INACTIVE, PROMO_NOT_YET_VALID,
 * PROMO_EXPIRED, PROMO_CUSTOMER_MISMATCH, PROMO_MIN_SUBTOTAL,
 * PROMO_EXHAUSTED) plus a human `message`.
 */

export const centsOf = (value: unknown): number =>
  Math.round(moneyNumber(value) * 100);
export const moneyOfCents = (cents: number): string =>
  (cents / 100).toFixed(2);

/** "10.00" -> "10", "12.50" -> "12.5" (label wording). */
export function trimPercent(value: unknown): string {
  const n = moneyNumber(value);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export function normalizePromoCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Discount magnitude in cents for a promo definition on a subtotal. */
export function computePromoDiscountCents(
  type: PromoType,
  value: unknown,
  subtotalCents: number,
): number {
  if (subtotalCents <= 0) return 0;
  if (type === 'PERCENT') {
    const pct = Math.min(90, Math.max(0, moneyNumber(value)));
    return Math.min(subtotalCents, Math.round((subtotalCents * pct) / 100));
  }
  return Math.min(subtotalCents, Math.max(0, centsOf(value)));
}

/** Standing customer pricing discount in cents (0 when unset). */
export function computeCustomerDiscountCents(
  discountPercent: unknown,
  subtotalCents: number,
): number {
  if (subtotalCents <= 0) return 0;
  const pct = Math.min(90, Math.max(0, moneyNumber(discountPercent)));
  if (pct <= 0) return 0;
  return Math.min(subtotalCents, Math.round((subtotalCents * pct) / 100));
}

export function promoDiscountLabel(
  code: string,
  type: PromoType,
  value: unknown,
): string {
  return type === 'PERCENT'
    ? `Promo ${code} (-${trimPercent(value)}%)`
    : `Promo ${code} (-${moneyString(value)} MAD)`;
}

export function customerDiscountLabel(discountPercent: unknown): string {
  return `Customer discount (-${trimPercent(discountPercent)}%)`;
}

/**
 * Split `totalCents` proportionally to `weights` (largest remainder,
 * ties broken by lowest index) so the parts sum EXACTLY to the total.
 * Used to allocate an order-level HT discount over invoice/return
 * lines. Callers that must agree across documents (invoice vs return
 * credit for the same order) sort lines by order-item id first, so
 * tie-breaking is identical on both sides.
 */
export function allocateProportionalCents(
  weights: number[],
  totalCents: number,
): number[] {
  const parts = weights.map(() => 0);
  const weightSum = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
  if (totalCents <= 0 || weightSum <= 0) return parts;
  // No cap at weightSum: weights may be quantities splitting a cent
  // total (return condition lines). Discount callers cap the discount
  // at the gross subtotal themselves, keeping parts <= line gross.
  const capped = totalCents;
  const remainders: { index: number; remainder: number }[] = [];
  let assigned = 0;
  weights.forEach((weight, index) => {
    const exact = (capped * Math.max(0, weight)) / weightSum;
    const floor = Math.floor(exact);
    parts[index] = floor;
    assigned += floor;
    remainders.push({ index, remainder: exact - floor });
  });
  remainders.sort(
    (a, b) => b.remainder - a.remainder || a.index - b.index,
  );
  for (let i = 0; assigned < capped && i < remainders.length; i++) {
    parts[remainders[i].index] += 1;
    assigned += 1;
  }
  return parts;
}

export interface PromoDefinition {
  type: PromoType;
  value: number;
  minSubtotalHt: number | null;
  maxUses: number | null;
  validFrom: Date | null;
  validUntil: Date | null;
}

/** Cross-field validation shared by create and (merged) update. */
export function validatePromoDefinition(
  def: PromoDefinition,
  usedCount = 0,
): void {
  if (!Number.isFinite(def.value)) {
    throw new BadRequestException({
      code: 'PROMO_VALUE_INVALID',
      message: 'value must be a number.',
    });
  }
  if (def.type === 'PERCENT' && (def.value < 0 || def.value > 90)) {
    throw new BadRequestException({
      code: 'PROMO_VALUE_INVALID',
      message: 'A PERCENT promo value must be between 0 and 90.',
    });
  }
  if (def.type === 'FIXED' && def.value <= 0) {
    throw new BadRequestException({
      code: 'PROMO_VALUE_INVALID',
      message: 'A FIXED promo value must be greater than 0.',
    });
  }
  if (def.minSubtotalHt !== null && def.minSubtotalHt < 0) {
    throw new BadRequestException({
      code: 'PROMO_MIN_SUBTOTAL_INVALID',
      message: 'minSubtotalHt cannot be negative.',
    });
  }
  if (
    def.maxUses !== null &&
    (!Number.isInteger(def.maxUses) || def.maxUses < 1)
  ) {
    throw new BadRequestException({
      code: 'PROMO_MAX_USES_INVALID',
      message: 'maxUses must be a positive integer or null (unlimited).',
    });
  }
  if (def.maxUses !== null && def.maxUses < usedCount) {
    throw new BadRequestException({
      code: 'PROMO_MAX_USES_INVALID',
      message: `maxUses (${def.maxUses}) cannot be below the ${usedCount} use(s) already recorded.`,
    });
  }
  for (const [field, date] of [
    ['validFrom', def.validFrom],
    ['validUntil', def.validUntil],
  ] as const) {
    if (date !== null && Number.isNaN(date.getTime())) {
      throw new BadRequestException({
        code: 'PROMO_DATES_INVALID',
        message: `${field} is not a valid date.`,
      });
    }
  }
  if (
    def.validFrom !== null &&
    def.validUntil !== null &&
    def.validFrom.getTime() > def.validUntil.getTime()
  ) {
    throw new BadRequestException({
      code: 'PROMO_DATES_INVALID',
      message: 'validFrom must be before or equal to validUntil.',
    });
  }
}

function promoError(code: string, message: string): BadRequestException {
  return new BadRequestException({ code, message });
}

/** Serialise a promo code; money fields are 2-decimal strings. */
export function promoView(promo: Record<string, unknown>) {
  return {
    id: promo.id,
    organizationId: promo.organizationId,
    code: promo.code,
    type: promo.type,
    value: moneyString(promo.value),
    minSubtotalHt:
      promo.minSubtotalHt === null || promo.minSubtotalHt === undefined
        ? null
        : moneyString(promo.minSubtotalHt),
    maxUses: promo.maxUses ?? null,
    usedCount: promo.usedCount ?? 0,
    validFrom: promo.validFrom ?? null,
    validUntil: promo.validUntil ?? null,
    active: promo.active ?? true,
    customerId: promo.customerId ?? null,
    createdAt: promo.createdAt,
    updatedAt: promo.updatedAt ?? promo.createdAt,
  };
}

type PromoRow = {
  id: string;
  organizationId: string;
  code: string;
  type: PromoType;
  value: unknown;
  minSubtotalHt: unknown;
  maxUses: number | null;
  usedCount: number;
  validFrom: Date | null;
  validUntil: Date | null;
  active: boolean;
  customerId: string | null;
};

/**
 * Resolve + claim a promo code inside the order transaction (the
 * caller's PrismaService.withOrganization tx, so the claim runs
 * under the same RLS GUC and commits/rolls back with the order).
 *
 * The claim is a single conditional updateMany (active, inside the
 * validity window, usedCount < maxUses) so two concurrent orders
 * cannot both take the last use: the loser matches 0 rows and its
 * whole transaction (stock decrements included) rolls back. Because
 * the claim lives in the order transaction, an idempotency-key replay
 * (which never enters the transaction, or rolls back on the unique
 * key) can never double-increment usedCount.
 */
export async function resolveAndClaimPromo(
  // Structural tx type: the Prisma transaction client (or a test fake).
  tx: {
    promoCode: {
      findFirst: (args: never) => Promise<PromoRow | null>;
      updateMany: (args: never) => Promise<{ count: number }>;
    };
  },
  args: {
    organizationId: string;
    code: string;
    customerId: string;
    subtotalCents: number;
    now?: Date;
  },
): Promise<{ promo: PromoRow; discountCents: number; label: string }> {
  const now = args.now ?? new Date();
  const code = normalizePromoCode(args.code);
  const promo = await tx.promoCode.findFirst({
    where: { organizationId: args.organizationId, code },
  } as never);
  if (!promo) {
    throw promoError('PROMO_NOT_FOUND', `Promo code "${code}" was not found.`);
  }
  assertPromoUsable(promo, args, now);

  const { count } = await tx.promoCode.updateMany({
    where: {
      id: promo.id,
      organizationId: args.organizationId,
      active: true,
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
        { OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
        ...(promo.maxUses !== null && promo.maxUses !== undefined
          ? [{ usedCount: { lt: promo.maxUses } }]
          : []),
      ],
    },
    data: { usedCount: { increment: 1 } },
  } as never);
  if (count === 0) {
    // Lost a race (deactivated, window closed, or last use taken):
    // re-read to report the precise reason.
    const fresh = await tx.promoCode.findFirst({
      where: { id: promo.id, organizationId: args.organizationId },
    } as never);
    if (fresh) assertPromoUsable(fresh, args, now);
    throw promoError(
      'PROMO_EXHAUSTED',
      `Promo code "${code}" has no uses left.`,
    );
  }

  return {
    promo,
    discountCents: computePromoDiscountCents(
      promo.type,
      promo.value,
      args.subtotalCents,
    ),
    label: promoDiscountLabel(promo.code, promo.type, promo.value),
  };
}

function assertPromoUsable(
  promo: PromoRow,
  args: { customerId: string; subtotalCents: number },
  now: Date,
): void {
  if (!promo.active) {
    throw promoError(
      'PROMO_INACTIVE',
      `Promo code "${promo.code}" is inactive.`,
    );
  }
  if (promo.validFrom && new Date(promo.validFrom).getTime() > now.getTime()) {
    throw promoError(
      'PROMO_NOT_YET_VALID',
      `Promo code "${promo.code}" is not valid yet.`,
    );
  }
  if (
    promo.validUntil &&
    new Date(promo.validUntil).getTime() < now.getTime()
  ) {
    throw promoError(
      'PROMO_EXPIRED',
      `Promo code "${promo.code}" has expired.`,
    );
  }
  if (promo.customerId && promo.customerId !== args.customerId) {
    throw promoError(
      'PROMO_CUSTOMER_MISMATCH',
      `Promo code "${promo.code}" is reserved for another customer.`,
    );
  }
  if (
    promo.minSubtotalHt !== null &&
    promo.minSubtotalHt !== undefined &&
    args.subtotalCents < centsOf(promo.minSubtotalHt)
  ) {
    throw promoError(
      'PROMO_MIN_SUBTOTAL',
      `Promo code "${promo.code}" requires a subtotal of at least ${moneyString(promo.minSubtotalHt)} MAD HT.`,
    );
  }
  if (
    promo.maxUses !== null &&
    promo.maxUses !== undefined &&
    (promo.usedCount ?? 0) >= promo.maxUses
  ) {
    throw promoError(
      'PROMO_EXHAUSTED',
      `Promo code "${promo.code}" has no uses left.`,
    );
  }
}

@Injectable()
export class PromosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async list(organizationId: string) {
    const promos = await this.prisma.withOrganization(
      organizationId,
      async (tx) =>
        tx.promoCode.findMany({
          where: { organizationId },
          orderBy: { createdAt: 'desc' },
          take: 200,
        }),
    );
    return promos.map((p) => promoView(p as never));
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const promo = await tx.promoCode.findFirst({
      where: { id, organizationId },
    });
    if (!promo) throw new NotFoundException('Promo code not found.');
    return promo;
  }

  async get(organizationId: string, id: string) {
    const promo = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    return promoView(promo as never);
  }

  /** A restricted code must point at a customer of the same tenant. */
  private async assertCustomerInOrg(
    tx: TenantTx,
    organizationId: string,
    customerId: string | null | undefined,
  ) {
    if (!customerId) return;
    const customer = await tx.customer.findFirst({
      where: { id: customerId, organizationId },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Customer not found.');
  }

  private async assertCodeFree(
    tx: TenantTx,
    organizationId: string,
    code: string,
    exceptId?: string,
  ) {
    const clash = await tx.promoCode.findFirst({
      where: {
        organizationId,
        code,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException(`A promo code "${code}" already exists.`);
    }
  }

  async create(organizationId: string, dto: CreatePromoDto, auth?: AuthContext) {
    const code = normalizePromoCode(dto.code);
    const definition: PromoDefinition = {
      type: dto.type,
      value: dto.value,
      minSubtotalHt: dto.minSubtotalHt ?? null,
      maxUses: dto.maxUses ?? null,
      validFrom: dto.validFrom ? new Date(dto.validFrom) : null,
      validUntil: dto.validUntil ? new Date(dto.validUntil) : null,
    };
    validatePromoDefinition(definition);
    try {
      const promo = await this.prisma.withOrganization(
        organizationId,
        async (tx) => {
          await this.assertCustomerInOrg(tx, organizationId, dto.customerId);
          await this.assertCodeFree(tx, organizationId, code);
          const created = await tx.promoCode.create({
            data: {
              organizationId,
              code,
              type: definition.type,
              value: moneyOfCents(centsOf(definition.value)),
              minSubtotalHt:
                definition.minSubtotalHt === null
                  ? null
                  : moneyOfCents(centsOf(definition.minSubtotalHt)),
              maxUses: definition.maxUses,
              validFrom: definition.validFrom,
              validUntil: definition.validUntil,
              active: dto.active ?? true,
              customerId: dto.customerId ?? null,
            },
          });
          await this.audit.recordFor(auth, organizationId, 'promo.create', 'promo_code', created.id, {
            code: created.code,
            type: created.type,
            value: moneyString(created.value),
            customerId: created.customerId ?? null,
          }, tx);
          return created;
        },
      );
      return promoView(promo as never);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(`A promo code "${code}" already exists.`);
      }
      throw error;
    }
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdatePromoDto,
    auth?: AuthContext,
  ) {
    let code = '';
    try {
      return await this.prisma.withOrganization(organizationId, async (tx) => {
        const existing = await this.findInOrg(tx, organizationId, id);
        code =
          dto.code !== undefined ? normalizePromoCode(dto.code) : existing.code;
        const definition: PromoDefinition = {
          type: dto.type ?? (existing.type as PromoType),
          value: dto.value ?? moneyNumber(existing.value),
          minSubtotalHt:
            dto.minSubtotalHt !== undefined
              ? dto.minSubtotalHt
              : existing.minSubtotalHt === null
                ? null
                : moneyNumber(existing.minSubtotalHt),
          maxUses: dto.maxUses !== undefined ? dto.maxUses : existing.maxUses,
          validFrom:
            dto.validFrom !== undefined
              ? dto.validFrom
                ? new Date(dto.validFrom)
                : null
              : existing.validFrom,
          validUntil:
            dto.validUntil !== undefined
              ? dto.validUntil
                ? new Date(dto.validUntil)
                : null
              : existing.validUntil,
        };
        validatePromoDefinition(definition, existing.usedCount ?? 0);
        if (dto.customerId !== undefined) {
          await this.assertCustomerInOrg(tx, organizationId, dto.customerId);
        }
        if (code !== existing.code) {
          await this.assertCodeFree(tx, organizationId, code, id);
        }
        const data: Record<string, unknown> = {
          code,
          type: definition.type,
          value: moneyOfCents(centsOf(definition.value)),
          minSubtotalHt:
            definition.minSubtotalHt === null
              ? null
              : moneyOfCents(centsOf(definition.minSubtotalHt)),
          maxUses: definition.maxUses,
          validFrom: definition.validFrom,
          validUntil: definition.validUntil,
        };
        if (dto.active !== undefined) data.active = dto.active;
        if (dto.customerId !== undefined) data.customerId = dto.customerId;
        const promo = await tx.promoCode.update({
          where: { id },
          data: data as never,
        });
        await this.audit.recordFor(auth, organizationId, 'promo.update', 'promo_code', id, {
          code: promo.code,
          fields: Object.keys(data),
        }, tx);
        return promoView(promo as never);
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(`A promo code "${code}" already exists.`);
      }
      throw error;
    }
  }

  /**
   * Delete a promo code. Orders keep their discount snapshot; their
   * promoCodeId is set null by the FK, so cancelling such an order
   * afterwards has no use to restore (the code is gone).
   */
  async remove(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      await tx.promoCode.delete({ where: { id } });
      await this.audit.recordFor(auth, organizationId, 'promo.delete', 'promo_code', id, {
        code: existing.code,
      }, tx);
      return { id, deleted: true };
    });
  }
}
