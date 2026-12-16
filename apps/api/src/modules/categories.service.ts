import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { AuthContext, isUniqueConstraintError } from './common';
import { CreateCategoryDto, UpdateCategoryDto } from './categories.dto';

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async list(organizationId: string) {
    const categories = await this.prisma.category.findMany({
      where: { organizationId },
      include: {
        _count: { select: { products: { where: { archivedAt: null } } } },
      },
      orderBy: { name: 'asc' },
    });
    return categories.map((c) => ({
      id: c.id,
      organizationId: c.organizationId,
      name: c.name,
      createdAt: c.createdAt,
      productCount: c._count.products,
    }));
  }

  private async assertNameFree(
    organizationId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await this.prisma.category.findFirst({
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
    await this.assertNameFree(organizationId, dto.name);
    try {
      const category = await this.prisma.category.create({
        data: { organizationId, name: dto.name },
      });
      await this.audit.recordFor(auth, organizationId, 'category.create', 'category', category.id, {
        name: category.name,
      });
      return { ...category, productCount: 0 };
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
    const existing = await this.prisma.category.findFirst({
      where: { id, organizationId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Category not found.');
    await this.assertNameFree(organizationId, dto.name, id);
    try {
      const category = await this.prisma.category.update({
        where: { id },
        data: { name: dto.name },
        include: {
          _count: { select: { products: { where: { archivedAt: null } } } },
        },
      });
      await this.audit.recordFor(auth, organizationId, 'category.update', 'category', id, {
        name: dto.name,
      });
      const { _count, ...rest } = category;
      return { ...rest, productCount: _count.products };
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
    const existing = await this.prisma.category.findFirst({
      where: { id, organizationId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Category not found.');
    await this.prisma.$transaction(async (tx) => {
      await tx.product.updateMany({
        where: { organizationId, categoryId: id },
        data: { categoryId: null },
      });
      await tx.category.delete({ where: { id } });
    });
    await this.audit.recordFor(auth, organizationId, 'category.delete', 'category', id);
    return { id, deleted: true };
  }
}
