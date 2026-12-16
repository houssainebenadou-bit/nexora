import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  canSeeFinance,
  isUniqueConstraintError,
  moneyString,
  Role,
} from '../common/common';
import {
  CreateProductDto,
  ImportProductRow,
  StockMovementDto,
  UpdateProductDto,
  validateImportRow,
} from './products.dto';
import {
  decrementLevel,
  incrementLevel,
  resolveWarehouse,
} from '../stock/stock-helpers';
import {
  addToLot,
  consumeFefo,
  ensureLotsCoverLevels,
  fefoSort,
  lotView,
} from '../stock/lots';

const PRODUCT_INCLUDE = {
  category: { select: { id: true, name: true } },
  stockLevels: {
    select: {
      warehouseId: true,
      quantity: true,
      warehouse: { select: { name: true } },
    },
    orderBy: { warehouse: { createdAt: 'asc' as const } },
  },
} as const;

/**
 * Serialise a product row; money fields are 2-decimal strings
 * (Decimal). stockLevels breaks the cached `stock` total down by
 * warehouse (their quantities always sum to `stock`).
 */
export function productView(product: Record<string, unknown>, role?: Role) {
  const category = product.category as { id: string; name: string } | null | undefined;
  const stockLevels =
    (product.stockLevels as
      | {
          warehouseId: string;
          quantity: number;
          warehouse?: { name: string } | null;
          warehouseName?: string;
        }[]
      | undefined) ?? [];
  return {
    id: product.id,
    organizationId: product.organizationId,
    name: product.name,
    sku: product.sku,
    unitPrice: moneyString(product.unitPrice),
    // VIEWER: cost price redacted (null); web num() renders it as 0
    // and the inventory UI hides the column for VIEWER.
    costPrice: canSeeFinance(role)
      ? moneyString(product.costPrice ?? 0)
      : null,
    taxRate: product.taxRate ?? 20,
    stock: product.stock,
    reorderLevel: product.reorderLevel ?? 5,
    trackLots: product.trackLots ?? false,
    categoryId: product.categoryId ?? null,
    category: category ? { id: category.id, name: category.name } : null,
    stockLevels: stockLevels.map((level) => ({
      warehouseId: level.warehouseId,
      warehouseName: level.warehouse?.name ?? level.warehouseName ?? null,
      quantity: level.quantity,
    })),
    archivedAt: product.archivedAt ?? null,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt ?? product.createdAt,
  };
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  private async assertCategoryInOrg(
    tx: TenantTx,
    organizationId: string,
    categoryId: string,
  ) {
    const category = await tx.category.findFirst({
      where: { id: categoryId, organizationId },
      select: { id: true },
    });
    if (!category) throw new NotFoundException('Category not found.');
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const product = await tx.product.findFirst({
      where: { id, organizationId },
      include: PRODUCT_INCLUDE,
    });
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }

  async list(organizationId: string, search?: string, categoryId?: string, includeArchived = false, role?: Role) {
    const term = search?.trim();
    const products = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.product.findMany({
        where: {
          organizationId,
          ...(includeArchived ? {} : { archivedAt: null }),
          ...(categoryId ? { categoryId } : {}),
          ...(term
            ? {
                OR: [
                  { name: { contains: term, mode: 'insensitive' as const } },
                  { sku: { contains: term, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
        include: PRODUCT_INCLUDE,
        orderBy: { createdAt: 'desc' },
      }),
    );
    return products.map((p) => productView(p as never, role));
  }

  async get(organizationId: string, id: string, role?: Role) {
    const product = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    return productView(product as never, role);
  }

  async create(
    organizationId: string,
    dto: CreateProductDto,
    auth?: AuthContext,
  ) {
    const initialStock = dto.initialStock ?? 0;
    try {
      const product = await this.prisma.withOrganization(organizationId, async (tx) => {
        if (dto.categoryId) {
          await this.assertCategoryInOrg(tx, organizationId, dto.categoryId);
        }
        const warehouse = await resolveWarehouse(
          tx,
          organizationId,
          dto.initialWarehouseId ?? dto.warehouseId,
        );
        const created = await tx.product.create({
          data: {
            organizationId,
            name: dto.name,
            sku: dto.sku,
            unitPrice: dto.unitPrice,
            costPrice: dto.costPrice ?? 0,
            taxRate: dto.taxRate ?? 20,
            stock: initialStock,
            reorderLevel: dto.reorderLevel ?? 5,
            trackLots: dto.trackLots ?? false,
            categoryId: dto.categoryId ?? null,
          },
        });
        // Opening level row (even at 0) keeps the warehouse breakdown
        // complete; cached stock and level sum stay equal.
        await tx.stockLevel.create({
          data: {
            organizationId,
            productId: created.id,
            warehouseId: warehouse.id,
            quantity: initialStock,
          },
        });
        // Keep the movement ledger complete: opening stock is a movement,
        // so history always explains the current stock level.
        if (initialStock > 0) {
          await tx.stockMovement.create({
            data: {
              organizationId,
              productId: created.id,
              warehouseId: warehouse.id,
              quantity: initialStock,
              reason: 'Initial stock',
            },
          });
          // Lot-tracked opening stock lands in one lot (the given
          // lotNumber/expiryDate, else the no-expiry LEGACY lot).
          if (dto.trackLots) {
            await addToLot(tx, {
              organizationId,
              productId: created.id,
              warehouseId: warehouse.id,
              quantity: initialStock,
              lotNumber: dto.lotNumber,
              expiryDate: dto.expiryDate,
            });
          }
        }
        const full = await tx.product.findUniqueOrThrow({
          where: { id: created.id },
          include: PRODUCT_INCLUDE,
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'product.create',
          'product',
          full.id,
          { sku: dto.sku, initialStock },
          tx,
        );
        return full;
      });
      this.alerts.scheduleEvaluate(organizationId);
      return productView(product as never);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A product with SKU "${dto.sku}" already exists.`,
        );
      }
      throw error;
    }
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdateProductDto,
    auth?: AuthContext,
  ) {
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.sku !== undefined) data.sku = dto.sku;
    if (dto.unitPrice !== undefined) data.unitPrice = dto.unitPrice;
    if (dto.costPrice !== undefined) data.costPrice = dto.costPrice;
    if (dto.taxRate !== undefined) data.taxRate = dto.taxRate;
    if (dto.reorderLevel !== undefined) data.reorderLevel = dto.reorderLevel;
    if (dto.categoryId !== undefined) data.categoryId = dto.categoryId;
    if (dto.trackLots !== undefined) data.trackLots = dto.trackLots;
    try {
      const product = await this.prisma.withOrganization(
        organizationId,
        async (tx) => {
          const existing = await this.findInOrg(tx, organizationId, id);
          if (dto.categoryId) {
            await this.assertCategoryInOrg(tx, organizationId, dto.categoryId);
          }
          const trackLotsChange =
            dto.trackLots !== undefined &&
            dto.trackLots !==
              Boolean((existing as { trackLots?: boolean }).trackLots)
              ? dto.trackLots
              : undefined;
          if (trackLotsChange === false) {
            // Disabling is blocked while expiry-dated lots still
            // hold stock: dropping them would silently lose the
            // expiry information. Sell/adjust them to zero first.
            // No-expiry (LEGACY) lots are removed with the flag.
            const expiryLots = await tx.lot.findMany({
              where: {
                organizationId,
                productId: id,
                expiryDate: { not: null },
                quantity: { gt: 0 },
              },
              select: { id: true, lotNumber: true, quantity: true },
            });
            if (expiryLots.length > 0) {
              throw new BadRequestException(
                'Cannot disable lot tracking while lots with an expiry date still hold stock. ' +
                  'Sell or adjust those lots to zero first.',
              );
            }
            await tx.lot.deleteMany({
              where: { organizationId, productId: id },
            });
          }
          const updated = await tx.product.update({
            where: { id },
            data,
            include: PRODUCT_INCLUDE,
          });
          if (trackLotsChange === true) {
            // Existing stock becomes LEGACY lots (no expiry), one
            // per warehouse level, so the lot invariant holds.
            await ensureLotsCoverLevels(tx, organizationId, id);
          }
          await this.audit.recordFor(
            auth,
            organizationId,
            'product.update',
            'product',
            id,
            { fields: Object.keys(data) },
            tx,
          );
          return updated;
        },
      );
      this.alerts.scheduleEvaluate(organizationId);
      return productView(product as never);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A product with SKU "${dto.sku}" already exists.`,
        );
      }
      throw error;
    }
  }

  /** Soft-archive: history (movements, order items) is preserved. */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    let mutated = false;
    const product = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const existing = await this.findInOrg(tx, organizationId, id);
        if (existing.archivedAt) return existing;
        mutated = true;
        const updated = await tx.product.update({
          where: { id },
          data: { archivedAt: new Date() },
          include: PRODUCT_INCLUDE,
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'product.archive',
          'product',
          id,
          null,
          tx,
        );
        return updated;
      },
    );
    if (mutated) this.alerts.scheduleEvaluate(organizationId);
    return productView(product as never);
  }

  async restore(organizationId: string, id: string, auth?: AuthContext) {
    let mutated = false;
    const product = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const existing = await this.findInOrg(tx, organizationId, id);
        if (!existing.archivedAt) return existing;
        mutated = true;
        const updated = await tx.product.update({
          where: { id },
          data: { archivedAt: null },
          include: PRODUCT_INCLUDE,
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'product.restore',
          'product',
          id,
          null,
          tx,
        );
        return updated;
      },
    );
    if (mutated) this.alerts.scheduleEvaluate(organizationId);
    return productView(product as never);
  }

  async moveStock(
    organizationId: string,
    id: string,
    dto: StockMovementDto,
    auth?: AuthContext,
  ) {
    if (dto.quantity === 0) {
      throw new BadRequestException('Quantity cannot be zero.');
    }
    const product = await this.prisma.withOrganization(organizationId, async (tx) => {
      // Existence check first so "not found", "archived" and
      // "insufficient stock" stay distinct errors. The organizationId
      // scope makes cross-tenant ids indistinguishable from missing.
      const existing = await tx.product.findFirst({
        where: { id, organizationId },
        select: { id: true, name: true, sku: true, archivedAt: true, trackLots: true },
      });
      if (!existing) throw new NotFoundException('Product not found.');
      if (existing.archivedAt) {
        throw new BadRequestException(
          'Cannot move stock for an archived product.',
        );
      }
      const warehouse = await resolveWarehouse(
        tx,
        organizationId,
        dto.warehouseId,
      );

      // Level and cached total move together, both conditionally, so
      // concurrent movements cannot lose each other, drive either
      // below zero, or break stock = SUM(levels).
      if (dto.quantity < 0) {
        const taken = await decrementLevel(
          tx,
          organizationId,
          id,
          warehouse.id,
          -dto.quantity,
        );
        if (!taken) {
          throw new BadRequestException('Insufficient stock.');
        }
      } else {
        await incrementLevel(tx, organizationId, id, warehouse.id, dto.quantity);
      }
      const { count } = await tx.product.updateMany({
        where: {
          id,
          organizationId,
          archivedAt: null,
          stock: { gte: Math.max(0, -dto.quantity) },
        },
        data: { stock: { increment: dto.quantity } },
      });
      if (count === 0) {
        throw new BadRequestException('Insufficient stock.');
      }
      // Lot invariant: inbound merges into the named lot (LEGACY by
      // default); outbound consumes FEFO and expired lots block a
      // manual out-movement (dispose via a stock count instead).
      if ((existing as { trackLots?: boolean }).trackLots) {
        if (dto.quantity > 0) {
          await addToLot(tx, {
            organizationId,
            productId: id,
            warehouseId: warehouse.id,
            quantity: dto.quantity,
            lotNumber: dto.lotNumber,
            expiryDate: dto.expiryDate,
          });
        } else {
          await consumeFefo(tx, {
            organizationId,
            productId: id,
            warehouseId: warehouse.id,
            quantity: -dto.quantity,
            productLabel: `"${existing.name}" (${existing.sku})`,
          });
        }
      }

      await tx.stockMovement.create({
        data: {
          organizationId,
          productId: id,
          warehouseId: warehouse.id,
          quantity: dto.quantity,
          reason: dto.reason,
        },
      });

      const full = await tx.product.findUniqueOrThrow({
        where: { id },
        include: PRODUCT_INCLUDE,
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'stock.move',
        'product',
        id,
        { quantity: dto.quantity, warehouseId: dto.warehouseId ?? null },
        tx,
      );
      return full;
    });
    this.alerts.scheduleEvaluate(organizationId);
    return productView(product as never);
  }

  /** Lots of one product (FEFO order), optionally one warehouse. */
  async listLots(organizationId: string, id: string, warehouseId?: string) {
    const lots = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const product = await tx.product.findFirst({
          where: { id, organizationId },
          select: { id: true, trackLots: true },
        });
        if (!product) throw new NotFoundException('Product not found.');
        if (warehouseId) {
          const warehouse = await tx.warehouse.findFirst({
            where: { id: warehouseId, organizationId },
            select: { id: true },
          });
          if (!warehouse) throw new NotFoundException('Warehouse not found.');
        }
        return tx.lot.findMany({
          where: {
            organizationId,
            productId: id,
            ...(warehouseId ? { warehouseId } : {}),
          },
          include: { warehouse: { select: { name: true } } },
        });
      },
    );
    return [...lots].sort(fefoSort).map((lot) => ({
      ...lotView(lot as never),
      warehouseName:
        (lot as { warehouse?: { name: string } | null }).warehouse?.name ??
        null,
    }));
  }

  async movements(organizationId: string, id: string) {
    const movements = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const product = await tx.product.findFirst({
          where: { id, organizationId },
          select: { id: true },
        });
        if (!product) throw new NotFoundException('Product not found.');
        return tx.stockMovement.findMany({
          where: { productId: id, organizationId },
          include: { warehouse: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 100,
        });
      },
    );
    return movements.map((m) => ({
      id: m.id,
      organizationId: m.organizationId,
      productId: m.productId,
      warehouseId: m.warehouseId ?? null,
      warehouseName: m.warehouse?.name ?? null,
      transferGroupId: m.transferGroupId ?? null,
      quantity: m.quantity,
      reason: m.reason,
      createdAt: m.createdAt,
    }));
  }

  /**
   * Bulk import with partial success: each row is validated and created
   * independently; failures are reported per row (1-based row number)
   * and never roll back the rows that succeeded. Initial stock lands
   * in `warehouseId` (or the default warehouse).
   */
  async importRows(
    organizationId: string,
    rawRows: unknown[],
    warehouseId?: string,
    auth?: AuthContext,
  ) {
    const errors: { row: number; sku?: string; message: string }[] = [];
    const valid: { rowNumber: number; row: ImportProductRow }[] = [];
    const seenSkus = new Set<string>();

    rawRows.forEach((raw, index) => {
      const rowNumber = index + 1;
      const result = validateImportRow(raw);
      if ('error' in result) {
        errors.push({ row: rowNumber, sku: result.sku, message: result.error });
        return;
      }
      if (seenSkus.has(result.row.sku)) {
        errors.push({
          row: rowNumber,
          sku: result.row.sku,
          message: `Duplicate SKU "${result.row.sku}" in import file.`,
        });
        return;
      }
      seenSkus.add(result.row.sku);
      valid.push({ rowNumber, row: result.row });
    });

    // CSV import is a long path, but partial success forbids one
    // transaction for the whole file (a failed row must not roll
    // back its neighbours, and a Postgres error would abort a
    // shared transaction anyway). So: one scoped transaction for
    // the pre-checks, then one per row, all with the long timeout.
    const importTxOptions = { timeout: 55_000, maxWait: 10_000 };

    // Resolve the target warehouse once, before creating anything, so a
    // bad warehouse id fails the whole request with 404/400. The
    // existing-SKU pre-check rides in the same scoped transaction.
    const { warehouse, existingSkus } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const warehouse = await resolveWarehouse(
          tx,
          organizationId,
          warehouseId,
        );
        const existing =
          valid.length > 0
            ? await tx.product.findMany({
                where: {
                  organizationId,
                  sku: { in: valid.map((v) => v.row.sku) },
                },
                select: { sku: true },
              })
            : [];
        return {
          warehouse,
          existingSkus: new Set(existing.map((prod) => prod.sku)),
        };
      },
      importTxOptions,
    );
    for (let i = valid.length - 1; i >= 0; i--) {
      if (existingSkus.has(valid[i].row.sku)) {
        errors.push({
          row: valid[i].rowNumber,
          sku: valid[i].row.sku,
          message: `A product with SKU "${valid[i].row.sku}" already exists.`,
        });
        valid.splice(i, 1);
      }
    }

    const categoryCache = new Map<string, string>();
    // Each distinct category resolves in its own scoped transaction
    // (cached afterwards), as before: a category created for a row
    // that later fails persists, and the unique-constraint race
    // recovery below can re-read in a fresh transaction instead of
    // querying an aborted one.
    const resolveCategory = async (name: string): Promise<string> => {
      const key = name.toLowerCase();
      const cached = categoryCache.get(key);
      if (cached) return cached;
      const findByName = (tx: TenantTx, mode?: 'insensitive') =>
        tx.category.findFirst({
          where: {
            organizationId,
            name: mode ? { equals: name, mode } : name,
          },
          select: { id: true },
        });
      let category: { id: string } | null;
      try {
        category = await this.prisma.withOrganization(
          organizationId,
          async (tx) => {
            const found = await findByName(tx, 'insensitive');
            if (found) return found;
            return tx.category.create({
              data: { organizationId, name },
              select: { id: true },
            });
          },
          importTxOptions,
        );
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        category = await this.prisma.withOrganization(
          organizationId,
          (tx) => findByName(tx),
          importTxOptions,
        );
        if (!category) throw error;
      }
      if (!category) throw new Error(`Category "${name}" could not be resolved.`);
      categoryCache.set(key, category.id);
      return category.id;
    };

    let created = 0;
    for (const { rowNumber, row } of valid) {
      try {
        const categoryId = row.categoryName
          ? await resolveCategory(row.categoryName)
          : null;
        const initialStock = row.initialStock ?? 0;
        await this.prisma.withOrganization(
          organizationId,
          async (tx) => {
            const product = await tx.product.create({
              data: {
                organizationId,
                name: row.name,
                sku: row.sku,
                unitPrice: row.unitPrice,
                costPrice: row.costPrice ?? 0,
                taxRate: row.taxRate ?? 20,
                stock: initialStock,
                reorderLevel: row.reorderLevel ?? 5,
                trackLots: row.trackLots ?? false,
                categoryId,
              },
            });
            await tx.stockLevel.create({
              data: {
                organizationId,
                productId: product.id,
                warehouseId: warehouse.id,
                quantity: initialStock,
              },
            });
            if (initialStock > 0) {
              await tx.stockMovement.create({
                data: {
                  organizationId,
                  productId: product.id,
                  warehouseId: warehouse.id,
                  quantity: initialStock,
                  reason: 'Initial stock',
                },
              });
              if (row.trackLots) {
                await addToLot(tx, {
                  organizationId,
                  productId: product.id,
                  warehouseId: warehouse.id,
                  quantity: initialStock,
                  lotNumber: row.lotNumber,
                  expiryDate: row.expiryDate,
                });
              }
            }
          },
          importTxOptions,
        );
        created++;
      } catch (error) {
        errors.push({
          row: rowNumber,
          sku: row.sku,
          message: isUniqueConstraintError(error)
            ? `A product with SKU "${row.sku}" already exists.`
            : 'Could not create this product.',
        });
      }
    }

    errors.sort((a, b) => a.row - b.row);
    // Audit after the per-row transactions commit; recordFor
    // self-scopes when no client is passed.
    await this.audit.recordFor(auth, organizationId, 'product.import', 'product', null, {
      created,
      errors: errors.length,
      warehouseId: warehouse.id,
    });
    this.alerts.scheduleEvaluate(organizationId);
    return { created, errors };
  }
}
