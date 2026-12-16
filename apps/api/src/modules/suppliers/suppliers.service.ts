import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, canSeeFinance, moneyNumber, Role } from '../common/common';
import { CreateSupplierDto, UpdateSupplierDto } from './suppliers.dto';

export function supplierView(supplier: Record<string, unknown>, role?: Role) {
  return {
    id: supplier.id,
    organizationId: supplier.organizationId,
    name: supplier.name,
    // VIEWER: supplier contact/ICE are sensitive business data.
    email: canSeeFinance(role) ? (supplier.email ?? null) : null,
    phone: canSeeFinance(role) ? (supplier.phone ?? null) : null,
    address: canSeeFinance(role) ? (supplier.address ?? null) : null,
    ice: canSeeFinance(role) ? (supplier.ice ?? null) : null,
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
    tx: TenantTx,
    organizationId: string,
    suppliers: T[],
    role?: Role,
  ) {
    if (suppliers.length === 0) return [];
    const grouped = await tx.purchaseOrder.groupBy({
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
      ...supplierView(supplier as never, role),
      purchaseOrderCount: bySupplier.get(supplier.id)?.purchaseOrderCount ?? 0,
      // VIEWER: purchase spend totals are cost data.
      totalPurchased: canSeeFinance(role)
        ? (bySupplier.get(supplier.id)?.totalPurchased ?? 0)
        : null,
    }));
  }

  async list(organizationId: string, search?: string, includeArchived = false, role?: Role) {
    const term = search?.trim();
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const suppliers = await tx.supplier.findMany({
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
      return this.withStats(tx, organizationId, suppliers, role);
    });
  }

  async create(
    organizationId: string,
    dto: CreateSupplierDto,
    auth?: AuthContext,
  ) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const supplier = await tx.supplier.create({
        data: {
          organizationId,
          name: dto.name,
          email: dto.email ?? null,
          phone: dto.phone ?? null,
          address: dto.address ?? null,
          ice: dto.ice ?? null,
        },
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'supplier.create',
        'supplier',
        supplier.id,
        { name: supplier.name },
        tx,
      );
      return {
        ...supplierView(supplier as never),
        purchaseOrderCount: 0,
        totalPurchased: 0,
      };
    });
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const supplier = await tx.supplier.findFirst({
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
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.ice !== undefined) data.ice = dto.ice;
    return this.prisma.withOrganization(organizationId, async (tx) => {
      await this.findInOrg(tx, organizationId, id);
      const supplier = await tx.supplier.update({
        where: { id },
        data,
      });
      await this.audit.recordFor(
        auth,
        organizationId,
        'supplier.update',
        'supplier',
        id,
        { fields: Object.keys(data) },
        tx,
      );
      const [withStats] = await this.withStats(tx, organizationId, [supplier]);
      return withStats;
    });
  }

  /**
   * Soft-archive. Always allowed: purchase orders keep their
   * supplierName snapshot, so history is unaffected.
   */
  async archive(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      const supplier = existing.archivedAt
        ? existing
        : await tx.supplier.update({
            where: { id },
            data: { archivedAt: new Date() },
          });
      if (!existing.archivedAt) {
        await this.audit.recordFor(
          auth,
          organizationId,
          'supplier.archive',
          'supplier',
          id,
          null,
          tx,
        );
      }
      const [withStats] = await this.withStats(tx, organizationId, [supplier]);
      return withStats;
    });
  }

  async restore(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, organizationId, id);
      const supplier = existing.archivedAt
        ? await tx.supplier.update({
            where: { id },
            data: { archivedAt: null },
          })
        : existing;
      if (existing.archivedAt) {
        await this.audit.recordFor(
          auth,
          organizationId,
          'supplier.restore',
          'supplier',
          id,
          null,
          tx,
        );
      }
      const [withStats] = await this.withStats(tx, organizationId, [supplier]);
      return withStats;
    });
  }
}
