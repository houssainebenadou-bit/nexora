import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext } from '../common/common';
import {
  DbClient,
  decrementLevel,
  incrementLevel,
  levelQuantity,
  resolveWarehouse,
} from './stock-helpers';
import { StockCountDto, TransferStockDto } from './stock.dto';
import { addToLot, consumeFefo } from './lots';

/**
 * Inter-warehouse transfers and physical stock counts. Product.stock
 * (the cached total) is unchanged by transfers; counts adjust both the
 * warehouse level and the cached total by the variance, in one
 * transaction, with ledger rows explaining every delta.
 */
@Injectable()
export class StockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly alerts: AlertsService = new AlertsService(prisma),
  ) {}

  async transfer(
    organizationId: string,
    dto: TransferStockDto,
    auth?: AuthContext,
  ) {
    if (dto.fromWarehouseId === dto.toWarehouseId) {
      throw new BadRequestException(
        'Source and destination warehouses must differ.',
      );
    }
    const transferGroupId = randomUUID();
    const result = await this.prisma.withOrganization(organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: dto.productId, organizationId },
        select: { id: true, name: true, sku: true, archivedAt: true, trackLots: true },
      });
      if (!product) throw new NotFoundException('Product not found.');
      if (product.archivedAt) {
        throw new BadRequestException(
          'Cannot transfer stock for an archived product.',
        );
      }
      const from = await resolveWarehouse(tx, organizationId, dto.fromWarehouseId);
      const to = await resolveWarehouse(tx, organizationId, dto.toWarehouseId);

      const taken = await decrementLevel(
        tx,
        organizationId,
        dto.productId,
        from.id,
        dto.quantity,
      );
      if (!taken) {
        throw new BadRequestException(
          `Insufficient stock for "${product.name}" (${product.sku}) in warehouse "${from.name}".`,
        );
      }
      await incrementLevel(tx, organizationId, dto.productId, to.id, dto.quantity);

      // Lots move with the stock, FEFO out of the source and merged
      // into matching lots at the destination (lotNumber/expiry
      // preserved). Expired lots may be relocated (allowExpired).
      if ((product as { trackLots?: boolean }).trackLots) {
        const allocations = await consumeFefo(tx, {
          organizationId,
          productId: dto.productId,
          warehouseId: from.id,
          quantity: dto.quantity,
          productLabel: `"${product.name}" (${product.sku})`,
          allowExpired: true,
        });
        for (const allocation of allocations) {
          await addToLot(tx, {
            organizationId,
            productId: dto.productId,
            warehouseId: to.id,
            quantity: allocation.quantity,
            lotNumber: allocation.lotNumber,
            expiryDate: allocation.expiryDate,
          });
        }
      }

      const reason = dto.reason ?? 'Stock transfer';
      await tx.stockMovement.createMany({
        data: [
          {
            organizationId,
            productId: dto.productId,
            warehouseId: from.id,
            transferGroupId,
            quantity: -dto.quantity,
            reason,
          },
          {
            organizationId,
            productId: dto.productId,
            warehouseId: to.id,
            transferGroupId,
            quantity: dto.quantity,
            reason,
          },
        ],
      });

      await this.audit.recordFor(
        auth,
        organizationId,
        'stock.transfer',
        'product',
        dto.productId,
        {
          fromWarehouseId: dto.fromWarehouseId,
          toWarehouseId: dto.toWarehouseId,
          quantity: dto.quantity,
          transferGroupId,
        },
        tx,
      );
      return {
        transferGroupId,
        productId: dto.productId,
        productName: product.name,
        sku: product.sku,
        fromWarehouseId: from.id,
        toWarehouseId: to.id,
        quantity: dto.quantity,
        fromQuantity: await levelQuantity(tx, dto.productId, from.id),
        toQuantity: await levelQuantity(tx, dto.productId, to.id),
      };
    });
    this.alerts.scheduleEvaluate(organizationId);
    return result;
  }

  /** Pure input validation; runs before any transaction is opened. */
  private assertNoDuplicateLines(dto: StockCountDto) {
    const seen = new Set<string>();
    for (const line of dto.lines) {
      if (seen.has(line.productId)) {
        throw new BadRequestException(
          'Duplicate product in stock count lines.',
        );
      }
      seen.add(line.productId);
    }
  }

  private async countLines(
    db: DbClient,
    organizationId: string,
    dto: StockCountDto,
  ) {
    const warehouse = await resolveWarehouse(db, organizationId, dto.warehouseId);
    const products = await db.product.findMany({
      where: { organizationId, id: { in: dto.lines.map((l) => l.productId) } },
      select: { id: true, name: true, sku: true, archivedAt: true, trackLots: true },
    });
    const byId = new Map(products.map((p: { id: string }) => [p.id, p]));
    for (const line of dto.lines) {
      if (!byId.has(line.productId)) {
        throw new NotFoundException('Product not found.');
      }
    }
    const levels = await db.stockLevel.findMany({
      where: {
        organizationId,
        warehouseId: warehouse.id,
        productId: { in: dto.lines.map((l) => l.productId) },
      },
      select: { productId: true, quantity: true },
    });
    const levelByProduct = new Map<string, number>(
      levels.map(
        (l: { productId: string; quantity: number }) =>
          [l.productId, l.quantity] as [string, number],
      ),
    );
    const lines = dto.lines.map((line) => {
      const product = byId.get(line.productId) as {
        name: string;
        sku: string;
        archivedAt: Date | null;
        trackLots?: boolean;
      };
      const currentQty: number = levelByProduct.get(line.productId) ?? 0;
      return {
        productId: line.productId,
        productName: product.name,
        sku: product.sku,
        archived: Boolean(product.archivedAt),
        trackLots: Boolean(product.trackLots),
        currentQty,
        countedQty: line.countedQty,
        variance: line.countedQty - currentQty,
      };
    });
    return { warehouse, lines };
  }

  async countPreview(organizationId: string, dto: StockCountDto) {
    this.assertNoDuplicateLines(dto);
    const { warehouse, lines } = await this.prisma.withOrganization(
      organizationId,
      (tx) => this.countLines(tx, organizationId, dto),
    );
    return {
      warehouseId: warehouse.id,
      warehouseName: warehouse.name,
      lines: lines.map(({ archived: _a, trackLots: _t, ...line }) => line),
      totalVariance: lines.reduce((sum, l) => sum + l.variance, 0),
    };
  }

  async countApply(
    organizationId: string,
    dto: StockCountDto,
    auth?: AuthContext,
  ) {
    this.assertNoDuplicateLines(dto);
    // Serializable isolation + explicit row locks (below): a count
    // reads current levels and writes variances derived from them,
    // so a concurrent sale/transfer/count touching the same rows
    // must not interleave and silently lose an update. One retry on
    // a serialization failure (P2034), like returns creation.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.countApplyOnce(organizationId, dto, auth);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (attempt === 0 && code === 'P2034') continue;
        throw error;
      }
    }
    throw new Error('unreachable');
  }

  private async countApplyOnce(
    organizationId: string,
    dto: StockCountDto,
    auth?: AuthContext,
  ) {
    const result = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        // Lock the counted Product + StockLevel rows in a stable
        // (sorted) order before reading levels, so concurrent counts
        // cannot deadlock and concurrent stock writers queue behind
        // the count instead of racing its variance computation.
        const productIds = dto.lines.map((l) => l.productId).sort();
        const raw = (
          tx as {
            $queryRawUnsafe?: (
              sql: string,
              ...values: unknown[]
            ) => Promise<unknown>;
          }
        ).$queryRawUnsafe;
        if (typeof raw === 'function' && productIds.length > 0) {
          const placeholders = productIds
            .map((_, i) => `$${i + 2}`)
            .join(', ');
          await raw.call(
            tx,
            `SELECT "id" FROM "Product" WHERE "organizationId" = $1 AND "id" IN (${placeholders}) ORDER BY "id" FOR UPDATE`,
            organizationId,
            ...productIds,
          );
          await raw.call(
            tx,
            `SELECT "id" FROM "StockLevel" WHERE "organizationId" = $1 AND "warehouseId" = $${productIds.length + 2} AND "productId" IN (${placeholders}) ORDER BY "productId" FOR UPDATE`,
            organizationId,
            ...productIds,
            dto.warehouseId,
          );
        }
      const { warehouse, lines } = await this.countLines(
        tx,
        organizationId,
        dto,
      );
      for (const line of lines) {
        if (line.archived) {
          throw new BadRequestException(
            `Product "${line.productName}" (${line.sku}) is archived and cannot be counted.`,
          );
        }
      }
      const reason = dto.reason ?? 'Stock count adjustment';
      for (const line of lines) {
        if (line.variance === 0) continue;
        if (line.variance > 0) {
          await incrementLevel(
            tx,
            organizationId,
            line.productId,
            warehouse.id,
            line.variance,
          );
        } else {
          const taken = await decrementLevel(
            tx,
            organizationId,
            line.productId,
            warehouse.id,
            -line.variance,
          );
          if (!taken) {
            throw new BadRequestException(
              `Insufficient stock for "${line.productName}" (${line.sku}).`,
            );
          }
        }
        const { count } = await tx.product.updateMany({
          where: {
            id: line.productId,
            organizationId,
            archivedAt: null,
            ...(line.variance < 0
              ? { stock: { gte: -line.variance } }
              : {}),
          },
          data: { stock: { increment: line.variance } },
        });
        if (count === 0) {
          throw new BadRequestException(
            `Insufficient stock for "${line.productName}" (${line.sku}).`,
          );
        }
        // Lot invariant: a counted surplus is unexplained stock, so
        // it lands in the LEGACY lot; a shortage consumes FEFO and
        // may write off expired lots (allowExpired).
        if (line.trackLots) {
          if (line.variance > 0) {
            await addToLot(tx, {
              organizationId,
              productId: line.productId,
              warehouseId: warehouse.id,
              quantity: line.variance,
            });
          } else {
            await consumeFefo(tx, {
              organizationId,
              productId: line.productId,
              warehouseId: warehouse.id,
              quantity: -line.variance,
              productLabel: `"${line.productName}" (${line.sku})`,
              allowExpired: true,
            });
          }
        }
        await tx.stockMovement.create({
          data: {
            organizationId,
            productId: line.productId,
            warehouseId: warehouse.id,
            quantity: line.variance,
            reason,
          },
        });
      }
      const totalVariance = lines.reduce((sum, l) => sum + l.variance, 0);
      await this.audit.recordFor(
        auth,
        organizationId,
        'stock.count',
        'warehouse',
        dto.warehouseId,
        { lines: dto.lines.length, totalVariance },
        tx,
      );
        return {
          warehouseId: warehouse.id,
          warehouseName: warehouse.name,
          lines: lines.map(({ archived: _a, trackLots: _t, ...line }) => line),
          totalVariance,
          applied: true,
        };
      },
      { isolationLevel: 'Serializable', timeout: 30_000 },
    );
    this.alerts.scheduleEvaluate(organizationId);
    return result;
  }
}
