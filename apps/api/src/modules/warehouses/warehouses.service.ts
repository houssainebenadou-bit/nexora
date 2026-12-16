import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, isUniqueConstraintError } from '../common/common';
import { ensureDefaultWarehouse } from '../stock/stock-helpers';
import { CreateWarehouseDto, UpdateWarehouseDto } from './warehouses.dto';

export function warehouseView(
  warehouse: Record<string, unknown>,
  stockUnits = 0,
) {
  return {
    id: warehouse.id,
    organizationId: warehouse.organizationId,
    name: warehouse.name,
    code: warehouse.code ?? null,
    isDefault: warehouse.isDefault ?? false,
    archivedAt: warehouse.archivedAt ?? null,
    stockUnits,
    createdAt: warehouse.createdAt,
    updatedAt: warehouse.updatedAt ?? warehouse.createdAt,
  };
}

@Injectable()
export class WarehousesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  private async stockUnitsByWarehouse(tx: TenantTx, organizationId: string) {
    const grouped = await tx.stockLevel.groupBy({
      by: ['warehouseId'],
      where: { organizationId },
      _sum: { quantity: true },
    });
    return new Map(
      grouped.map((g) => [g.warehouseId, g._sum.quantity ?? 0]),
    );
  }

  async list(organizationId: string, includeArchived = false) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      // Organizations created before round 2 get their default lazily.
      await ensureDefaultWarehouse(tx, organizationId);
      const [warehouses, units] = await Promise.all([
        tx.warehouse.findMany({
          where: {
            organizationId,
            ...(includeArchived ? {} : { archivedAt: null }),
          },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        }),
        this.stockUnitsByWarehouse(tx, organizationId),
      ]);
      return warehouses.map((w) =>
        warehouseView(w as never, units.get(w.id) ?? 0),
      );
    });
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const warehouse = await tx.warehouse.findFirst({
      where: { id, organizationId },
    });
    if (!warehouse) throw new NotFoundException('Warehouse not found.');
    return warehouse;
  }

  private async assertNameFree(
    tx: TenantTx,
    organizationId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await tx.warehouse.findFirst({
      where: {
        organizationId,
        name: { equals: name, mode: 'insensitive' as const },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException(
        `A warehouse named "${name}" already exists.`,
      );
    }
  }

  async create(
    organizationId: string,
    dto: CreateWarehouseDto,
    auth?: AuthContext,
  ) {
    try {
      return await this.prisma.withOrganization(organizationId, async (tx) => {
        await ensureDefaultWarehouse(tx, organizationId);
        await this.assertNameFree(tx, organizationId, dto.name);
        if (dto.isDefault) {
          await tx.warehouse.updateMany({
            where: { organizationId, isDefault: true },
            data: { isDefault: false },
          });
        }
        const warehouse = await tx.warehouse.create({
          data: {
            organizationId,
            name: dto.name,
            code: dto.code ?? null,
            isDefault: dto.isDefault ?? false,
          },
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'warehouse.create',
          'warehouse',
          warehouse.id,
          { name: warehouse.name, isDefault: warehouse.isDefault },
          tx,
        );
        return warehouseView(warehouse as never, 0);
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A warehouse named "${dto.name}" already exists.`,
        );
      }
      throw error;
    }
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdateWarehouseDto,
    auth?: AuthContext,
  ) {
    try {
      return await this.prisma.withOrganization(organizationId, async (tx) => {
        const existing = await this.findInOrg(tx, organizationId, id);
        if (existing.archivedAt) {
          throw new BadRequestException('Cannot update an archived warehouse.');
        }
        if (dto.name !== undefined) {
          await this.assertNameFree(tx, organizationId, dto.name, id);
        }
        if (dto.isDefault === false && existing.isDefault) {
          throw new BadRequestException(
            'Cannot unset the default warehouse; promote another warehouse instead.',
          );
        }
        if (dto.isDefault === true && !existing.isDefault) {
          await tx.warehouse.updateMany({
            where: { organizationId, isDefault: true },
            data: { isDefault: false },
          });
        }
        const data: Record<string, unknown> = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.code !== undefined) data.code = dto.code;
        if (dto.isDefault !== undefined) data.isDefault = dto.isDefault;
        const warehouse = await tx.warehouse.update({ where: { id }, data });
        await this.audit.recordFor(
          auth,
          organizationId,
          'warehouse.update',
          'warehouse',
          id,
          { fields: Object.keys(dto) },
          tx,
        );
        const units = await this.stockUnitsByWarehouse(tx, organizationId);
        return warehouseView(warehouse as never, units.get(id) ?? 0);
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A warehouse named "${dto.name}" already exists.`,
        );
      }
      throw error;
    }
  }

  async setDefault(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      if (existing.archivedAt) {
        throw new BadRequestException(
          'Cannot make an archived warehouse the default.',
        );
      }
      await tx.warehouse.updateMany({
        where: { organizationId, isDefault: true },
        data: { isDefault: false },
      });
      const warehouse = await tx.warehouse.update({
        where: { id },
        data: { isDefault: true },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'warehouse.set_default',
        'warehouse',
        id,
        null,
        tx,
      );
      const units = await this.stockUnitsByWarehouse(tx, organizationId);
      return warehouseView(warehouse as never, units.get(id) ?? 0);
    });
  }

  /** Soft-archive; the default and stocked warehouses are protected. */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      if (existing.archivedAt) {
        const units = await this.stockUnitsByWarehouse(tx, organizationId);
        return warehouseView(existing as never, units.get(id) ?? 0);
      }
      if (existing.isDefault) {
        throw new BadRequestException(
          'Cannot archive the default warehouse; promote another warehouse first.',
        );
      }
      const stocked = await tx.stockLevel.findFirst({
        where: { organizationId, warehouseId: id, quantity: { gt: 0 } },
        select: { id: true },
      });
      if (stocked) {
        throw new BadRequestException(
          'Cannot archive a warehouse that still holds stock; transfer it out first.',
        );
      }
      const warehouse = await tx.warehouse.update({
        where: { id },
        data: { archivedAt: new Date() },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'warehouse.archive',
        'warehouse',
        id,
        null,
        tx,
      );
      return warehouseView(warehouse as never, 0);
    });
  }
}
