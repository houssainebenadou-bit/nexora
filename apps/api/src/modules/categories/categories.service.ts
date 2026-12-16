import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, isUniqueConstraintError } from '../common/common';
import { CreateCategoryDto, UpdateCategoryDto } from './categories.dto';

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async list(organizationId: string) {
    const categories = await this.prisma.withOrganization(
      organizationId,
      (tx) =>
        tx.category.findMany({
          where: { organizationId },
          include: {
            _count: { select: { products: { where: { archivedAt: null } } } },
          },
          orderBy: { name: 'asc' },
        }),
    );
    return categories.map((c) => ({
      id: c.id,
      organizationId: c.organizationId,
      name: c.name,
      createdAt: c.createdAt,
      productCount: c._count.products,
    }));
  }

  private async assertNameFree(
    tx: TenantTx,
    organizationId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await tx.category.findFirst({
      where: {
        organizationId,
        name: { equals: name, mode: 'insensitive' as const },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException(`A category named "${name}" already exists.`);
    }
  }

  async create(organizationId: string, dto: CreateCategoryDto, auth?: AuthContext) {
    try {
      return await this.prisma.withOrganization(organizationId, async (tx) => {
        await this.assertNameFree(tx, organizationId, dto.name);
        const category = await tx.category.create({
          data: { organizationId, name: dto.name },
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'category.create',
          'category',
          category.id,
          { name: category.name },
          tx,
        );
        return { ...category, productCount: 0 };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A category named "${dto.name}" already exists.`,
        );
      }
      throw error;
    }
  }

  async update(organizationId: string, id: string, dto: UpdateCategoryDto, auth?: AuthContext) {
    try {
      return await this.prisma.withOrganization(organizationId, async (tx) => {
        const existing = await tx.category.findFirst({
          where: { id, organizationId },
          select: { id: true },
        });
        if (!existing) throw new NotFoundException('Category not found.');
        await this.assertNameFree(tx, organizationId, dto.name, id);
        const category = await tx.category.update({
          where: { id },
          data: { name: dto.name },
          include: {
            _count: { select: { products: { where: { archivedAt: null } } } },
          },
        });
        await this.audit.recordFor(
          auth,
          organizationId,
          'category.update',
          'category',
          id,
          { name: dto.name },
          tx,
        );
        const { _count, ...rest } = category;
        return { ...rest, productCount: _count.products };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          `A category named "${dto.name}" already exists.`,
        );
      }
      throw error;
    }
  }

  /** Delete the category; its products keep existing with categoryId null. */
  async remove(organizationId: string, id: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const existing = await tx.category.findFirst({
        where: { id, organizationId },
        select: { id: true },
      });
      if (!existing) throw new NotFoundException('Category not found.');
      await tx.product.updateMany({
        where: { organizationId, categoryId: id },
        data: { categoryId: null },
      });
      await tx.category.delete({ where: { id } });
      await this.audit.recordFor(
        auth,
        organizationId,
        'category.delete',
        'category',
        id,
        null,
        tx,
      );
      return { id, deleted: true };
    });
  }
}
