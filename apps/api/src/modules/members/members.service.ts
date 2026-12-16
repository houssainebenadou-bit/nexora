import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, isUniqueConstraintError, Role } from '../common/common';
import { AddMemberDto, UpdateOrganizationSettingsDto } from './members.dto';

function memberView(membership: {
  userId: string;
  role: string;
  createdAt: Date;
  user: { fullName: string; email: string };
}) {
  return {
    userId: membership.userId,
    fullName: membership.user.fullName,
    email: membership.user.email,
    role: membership.role as Role,
    joinedAt: membership.createdAt,
  };
}

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async list(organizationId: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const memberships = await tx.membership.findMany({
        where: { organizationId },
        include: { user: { select: { fullName: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      });
      return memberships.map(memberView);
    });
  }

  /** Add an EXISTING account to the organization (no invitations yet). */
  async add(auth: AuthContext, dto: AddMemberDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      if (dto.role === 'OWNER' && auth.role !== 'OWNER') {
        throw new ForbiddenException('Only an owner can grant the OWNER role.');
      }
      const email = dto.email.trim().toLowerCase();
      const user = await tx.user.findUnique({ where: { email } });
      if (!user) {
        throw new NotFoundException(
          'No account found for this email. Ask them to register first.',
        );
      }
      const existing = await tx.membership.findFirst({
        where: { userId: user.id, organizationId: auth.organizationId },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException('This user is already a member.');
      }
      try {
        const membership = await tx.membership.create({
          data: {
            userId: user.id,
            organizationId: auth.organizationId,
            role: dto.role,
          },
          include: { user: { select: { fullName: true, email: true } } },
        });
        await this.audit.recordFor(auth, auth.organizationId, 'member.add', 'member', user.id, {
          role: dto.role,
        },
          tx,
        );
        return memberView(membership);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException('This user is already a member.');
        }
        throw error;
      }
    });
  }

  private async findMembership(tx: TenantTx, organizationId: string, userId: string) {
    const membership = await tx.membership.findFirst({
      where: { organizationId, userId },
      include: { user: { select: { fullName: true, email: true } } },
    });
    if (!membership) throw new NotFoundException('Member not found.');
    return membership;
  }

  private async ownerCount(tx: TenantTx, organizationId: string): Promise<number> {
    return tx.membership.count({
      where: { organizationId, role: 'OWNER' },
    });
  }

  /** OWNER only (enforced by the members:role-change permission). */
  async updateRole(auth: AuthContext, userId: string, role: Role) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const target = await this.findMembership(tx, auth.organizationId, userId);
      if (target.role === 'OWNER' && role !== 'OWNER') {
        if ((await this.ownerCount(tx, auth.organizationId)) <= 1) {
          throw new BadRequestException(
            'Cannot demote the last owner of the organization.',
          );
        }
      }
      const updated = await tx.membership.update({
        where: { id: target.id },
        data: { role },
        include: { user: { select: { fullName: true, email: true } } },
      });
      await this.audit.recordFor(auth, auth.organizationId, 'member.role_change', 'member', userId, {
        from: target.role,
        to: role,
      },
        tx,
      );
      return memberView(updated);
    });
  }

  async remove(auth: AuthContext, userId: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      if (userId === auth.userId) {
        throw new BadRequestException('You cannot remove yourself.');
      }
      const target = await this.findMembership(tx, auth.organizationId, userId);
      if (target.role === 'OWNER') {
        if (auth.role !== 'OWNER') {
          throw new ForbiddenException('Only an owner can remove an owner.');
        }
        if ((await this.ownerCount(tx, auth.organizationId)) <= 1) {
          throw new BadRequestException(
            'Cannot remove the last owner of the organization.',
          );
        }
      }
      await tx.membership.delete({ where: { id: target.id } });
      await this.audit.recordFor(auth, auth.organizationId, 'member.remove', 'member', userId, {
        role: target.role,
      },
        tx,
      );
      return { userId, removed: true };
    });
  }
}

const ORGANIZATION_SELECT = {
  id: true,
  name: true,
  slug: true,
  legalName: true,
  ice: true,
  taxId: true,
  rc: true,
  address: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async get(organizationId: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({
        where: { id: organizationId },
        select: ORGANIZATION_SELECT,
      });
      if (!organization) throw new NotFoundException('Organization not found.');
      return organization;
    });
  }

  /** OWNER only (enforced by the organization:update permission). */
  async update(organizationId: string, name: string, auth?: AuthContext) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const organization = await tx.organization.update({
        where: { id: organizationId },
        data: { name },
        select: ORGANIZATION_SELECT,
      });
      await this.audit.recordFor(auth, organizationId, 'organization.update', 'organization', organizationId, {
        name,
      },
        tx,
      );
      return organization;
    });
  }

  /** Legal profile (organization:settings, ADMIN+OWNER). */
  async getSettings(organizationId: string) {
    return this.get(organizationId);
  }

  async updateSettings(
    auth: AuthContext,
    dto: UpdateOrganizationSettingsDto,
  ) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const data: Record<string, unknown> = {};
      for (const field of [
        'name',
        'legalName',
        'ice',
        'taxId',
        'rc',
        'address',
        'phone',
      ] as const) {
        if (dto[field] !== undefined) data[field] = dto[field];
      }
      const organization = await tx.organization.update({
        where: { id: auth.organizationId },
        data,
        select: ORGANIZATION_SELECT,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'organization.settings',
        'organization',
        auth.organizationId,
        { fields: Object.keys(data) },
        tx,
      );
      return organization;
    });
  }
}
