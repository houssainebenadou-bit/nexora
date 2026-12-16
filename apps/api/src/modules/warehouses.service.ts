import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { AuthContext, isUniqueConstraintError } from './common';
import { ensureDefaultWarehouse } from './stock-helpers';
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

  private async stockUnitsByWarehouse(organizationId: string) {
    const grouped = await this.prisma.stockLevel.groupBy({
      by: ['warehouseId'],
      where: { organizationId },
      _sum: { quantity: true },
    });
    return new Map(
      grouped.map((g) => [g.warehouseId, g._sum.quantity ?? 0]),
    );
  }

  async list(organizationId: string, includeArchived = false) {
    // Organizations created before round 2 get their default lazily.
    await ensureDefaultWarehouse(this.prisma, organizationId);
    const [warehouses, units] = await Promise.all([
      this.prisma.warehouse.findMany({
        where: {
          organizationId,
          ...(includeArchived ? {} : { archivedAt: null }),
        },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      }),
      this.stockUnitsByWarehouse(organizationId),
    ]);
    return warehouses.map((w) =>
      warehouseView(w as never, units.get(w.id) ?? 0),
    );
  }

  private async findInOrg(organizationId: string, id: string) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id, organizationId },
    });
    if (!warehouse) throw new NotFoundException('Warehouse not found.');
    return warehouse;
  }

  private async assertNameFree(
    organizationId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await this.prisma.warehouse.findFirst({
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
    await ensureDefaultWarehouse(this.prisma, organizationId);
    await this.assertNameFree(organizationId, dto.name);
    try {
      const warehouse = await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          await tx.warehouse.updateMany({
            where: { organizationId, isDefault: true },
            data: { isDefault: false },
          });
        }
        return tx.warehouse.create({
          data: {
            organizationId,
            name: dto.name,
            code: dto.code ?? null,
            isDefault: dto.isDefault ?? false,
          },
        });
      });
      await this.audit.recordFor(auth, organizationId, 'warehouse.create', 'warehouse', warehouse.id, {
        name: warehouse.name,
        isDefault: warehouse.isDefault,
      });
      return warehouseView(warehouse as never, 0);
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
    const existing = await this.findInOrg(organizationId, id);
    if (existing.archivedAt) {
      throw new BadRequestException('Cannot update an archived warehouse.');
    }
    if (dto.name !== undefined) {
      await this.assertNameFree(organizationId, dto.name, id);
    }
    if (dto.isDefault === false && existing.isDefault) {
      throw new BadRequestException(
        'Cannot unset the default warehouse; promote another warehouse instead.',
      );
    }
    try {
      const warehouse = await this.prisma.$transaction(async (tx) => {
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
        return tx.warehouse.update({ where: { id }, data });
      });
      await this.audit.recordFor(auth, organizationId, 'warehouse.update', 'warehouse', id, {
        fields: Object.keys(dto),
      });
      const units = await this.stockUnitsByWarehouse(organizationId);
      return warehouseView(warehouse as never, units.get(id) ?? 0);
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
    const existing = await this.findInOrg(organizationId, id);
    if (existing.archivedAt) {
      throw new BadRequestException('Cannot make an archived warehouse the default.');
    }
    const warehouse = await this.prisma.$transaction(async (tx) => {
      await tx.warehouse.updateMany({
        where: { organizationId, isDefault: true },
        data: { isDefault: false },
      });
      return tx.warehouse.update({
        where: { id },
        data: { isDefault: true },
      });
    });
    await this.audit.recordFor(auth, organizationId, 'warehouse.set_default', 'warehouse', id);
    const units = await this.stockUnitsByWarehouse(organizationId);
    return warehouseView(warehouse as never, units.get(id) ?? 0);
  }

  /** Soft-archive; the default and stocked warehouses are protected. */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    const existing = await this.findInOrg(organizationId, id);
    if (existing.archivedAt) {
      const units = await this.stockUnitsByWarehouse(organizationId);
      return warehouseView(existing as never, units.get(id) ?? 0);
    }
    if (existing.isDefault) {
      throw new BadRequestException(
        'Cannot archive the default warehouse; promote another warehouse first.',
      );
    }
    const stocked = await this.prisma.stockLevel.findFirst({
      where: { organizationId, warehouseId: id, quantity: { gt: 0 } },
      select: { id: true },
    });
    if (stocked) {
      throw new BadRequestException(
        'Cannot archive a warehouse that still holds stock; transfer it out first.',
      );
    }
    const warehouse = await this.prisma.warehouse.update({
      where: { id },
      data: { archivedAt: new Date() },
    });
    await this.audit.recordFor(auth, organizationId, 'warehouse.archive', 'warehouse', id);
    return warehouseView(warehouse as never, 0);
  }
}
