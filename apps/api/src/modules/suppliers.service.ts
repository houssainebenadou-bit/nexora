import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { AuthContext, moneyNumber } from './common';
import { CreateSupplierDto, UpdateSupplierDto } from './suppliers.dto';

export function supplierView(supplier: Record<string, unknown>) {
  return {
    id: supplier.id,
    organizationId: supplier.organizationId,
    name: supplier.name,
    email: supplier.email ?? null,
    phone: supplier.phone ?? null,
    address: supplier.address ?? null,
    ice: supplier.ice ?? null,
    archivedAt: supplier.archivedAt ?? null,
    createdAt: supplier.createdAt,
    updatedAt: supplier.updatedAt ?? supplier.createdAt,
  };
}

@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  /** Attach purchaseOrderCount / totalPurchased (non-cancelled POs). */
  private async withStats<T extends { id: string }>(
    organizationId: string,
    suppliers: T[],
  ) {
    if (suppliers.length === 0) return [];
    const grouped = await this.prisma.purchaseOrder.groupBy({
      by: ['supplierId'],
      where: {
        organizationId,
        status: { not: 'CANCELLED' },
        supplierId: { in: suppliers.map((s) => s.id) },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
    const bySupplier = new Map(
      grouped.map((g) => [
        g.supplierId,
        {
          purchaseOrderCount: g._count._all,
          totalPurchased: moneyNumber(g._sum.total ?? 0),
        },
      ]),
    );
    return suppliers.map((supplier) => ({
      ...supplierView(supplier as never),
      purchaseOrderCount: bySupplier.get(supplier.id)?.purchaseOrderCount ?? 0,
      totalPurchased: bySupplier.get(supplier.id)?.totalPurchased ?? 0,
    }));
  }

  async list(organizationId: string, search?: string, includeArchived = false) {
    const term = search?.trim();
    const suppliers = await this.prisma.supplier.findMany({
      where: {
        organizationId,
        ...(includeArchived ? {} : { archivedAt: null }),
        ...(term
          ? {
              OR: [
                { name: { contains: term, mode: 'insensitive' as const } },
                { email: { contains: term, mode: 'insensitive' as const } },
                { phone: { contains: term, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    return this.withStats(organizationId, suppliers);
  }

  async create(
    organizationId: string,
    dto: CreateSupplierDto,
    auth?: AuthContext,
  ) {
    const supplier = await this.prisma.supplier.create({
      data: {
        organizationId,
        name: dto.name,
        email: dto.email ?? null,
        phone: dto.phone ?? null,
        address: dto.address ?? null,
        ice: dto.ice ?? null,
      },
    });
    await this.audit.recordFor(auth, organizationId, 'supplier.create', 'supplier', supplier.id, {
      name: supplier.name,
    });
    return { ...supplierView(supplier as never), purchaseOrderCount: 0, totalPurchased: 0 };
  }

  private async findInOrg(organizationId: string, id: string) {
    const supplier = await this.prisma.supplier.findFirst({
      where: { id, organizationId },
    });
    if (!supplier) throw new NotFoundException('Supplier not found.');
    return supplier;
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdateSupplierDto,
    auth?: AuthContext,
  ) {
    await this.findInOrg(organizationId, id);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.ice !== undefined) data.ice = dto.ice;
    const supplier = await this.prisma.supplier.update({
      where: { id },
      data,
    });
    await this.audit.recordFor(auth, organizationId, 'supplier.update', 'supplier', id, {
      fields: Object.keys(data),
    });
    const [withStats] = await this.withStats(organizationId, [supplier]);
    return withStats;
  }

  /**
   * Soft-archive. Always allowed: purchase orders keep their
   * supplierName snapshot, so history is unaffected.
   */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    const existing = await this.findInOrg(organizationId, id);
    const supplier = existing.archivedAt
      ? existing
      : await this.prisma.supplier.update({
          where: { id },
          data: { archivedAt: new Date() },
        });
    if (!existing.archivedAt) {
      await this.audit.recordFor(auth, organizationId, 'supplier.archive', 'supplier', id);
    }
    const [withStats] = await this.withStats(organizationId, [supplier]);
    return withStats;
  }

  async restore(organizationId: string, id: string, auth?: AuthContext) {
    const existing = await this.findInOrg(organizationId, id);
    const supplier = existing.archivedAt
      ? await this.prisma.supplier.update({
          where: { id },
          data: { archivedAt: null },
        })
      : existing;
    if (existing.archivedAt) {
      await this.audit.recordFor(auth, organizationId, 'supplier.restore', 'supplier', id);
    }
    const [withStats] = await this.withStats(organizationId, [supplier]);
    return withStats;
  }
}
