import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { verifyPassword } from '../auth/auth.crypto';
import { AuditService } from '../audit/audit.service';
import { AuthContext, Role } from '../common/common';

/**
 * User data rights: export everything tied to the account, and delete
 * the account (password-confirmed).
 *
 * Export contains the profile, memberships/organizations and the
 * audit events where the user is the actor. It NEVER contains
 * passwordHash, refresh tokens or auth tokens (explicit selects).
 *
 * Deletion rules:
 * - Sole OWNER of an organization that still has other members:
 *   refused with 409 listing those organizations (transfer ownership
 *   or remove the members first) — deleting would orphan the tenant.
 * - Organization where the user is the only member (and owner):
 *   the organization and its data are deleted with the account.
 * - Everywhere else the membership is simply removed; the
 *   organization and its audit trail (actor name snapshot) survive.
 * - The user row is deleted last; refresh tokens, auth tokens, AI
 *   rate-limit rows and memberships cascade from it.
 */

const AUDIT_EXPORT_LIMIT = 10_000;

/**
 * RLS EXEMPTION (identity path, like auth — see docs/RLS.md):
 * exportData/deleteAccount are cross-organization own-identity
 * operations. They read the user's memberships and audit events
 * across ALL organizations, check every organization's member list,
 * and purge sole-member organizations. Scoping them to the caller's
 * current organization via PrismaService.withOrganization would
 * break them under RLS (rows in other orgs would be invisible), so
 * they deliberately stay unscoped; every query is still constrained
 * to the authenticated user's own id / their own memberships.
 * There is no single-org tenant query in this service that should
 * scope instead.
 */

type TransactionClient = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

export interface BlockingOrganization {
  organizationId: string;
  organizationName: string;
  memberCount: number;
}

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async exportData(auth: AuthContext) {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        emailVerifiedAt: true,
        lastOrganizationId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) throw new UnauthorizedException('Authentication required.');

    const memberships = await this.prisma.membership.findMany({
      where: { userId: auth.userId },
      orderBy: { createdAt: 'asc' },
      include: {
        organization: {
          select: {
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
          },
        },
      },
    });

    const auditEvents = await this.prisma.auditEvent.findMany({
      where: { actorId: auth.userId },
      orderBy: { createdAt: 'asc' },
      take: AUDIT_EXPORT_LIMIT + 1,
      select: {
        id: true,
        organizationId: true,
        action: true,
        entity: true,
        entityId: true,
        metadata: true,
        createdAt: true,
      },
    });
    const auditTruncated = auditEvents.length > AUDIT_EXPORT_LIMIT;

    return {
      exportedAt: new Date().toISOString(),
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        emailVerified: Boolean(user.emailVerifiedAt),
        emailVerifiedAt: user.emailVerifiedAt,
        lastOrganizationId: user.lastOrganizationId,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      memberships: memberships.map((m) => ({
        organizationId: m.organizationId,
        role: m.role as Role,
        joinedAt: m.createdAt,
        organization: m.organization,
      })),
      auditEvents: auditEvents.slice(0, AUDIT_EXPORT_LIMIT),
      ...(auditTruncated
        ? { auditEventsTruncatedAt: AUDIT_EXPORT_LIMIT }
        : {}),
    };
  }

  async deleteAccount(
    auth: AuthContext,
    password: string,
  ): Promise<{
    deleted: true;
    deletedOrganizations: string[];
    leftOrganizations: string[];
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!user) throw new UnauthorizedException('Authentication required.');
    const passwordOk = await verifyPassword(password, user.passwordHash);
    if (!passwordOk) {
      throw new UnauthorizedException('Password confirmation failed.');
    }

    const memberships = await this.prisma.membership.findMany({
      where: { userId: auth.userId },
      include: { organization: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'asc' },
    });

    const blocking: BlockingOrganization[] = [];
    const soleMemberOrgIds: string[] = [];
    const leftOrganizationIds: string[] = [];
    for (const membership of memberships) {
      const members = await this.prisma.membership.findMany({
        where: { organizationId: membership.organizationId },
        select: { userId: true, role: true },
      });
      const ownerCount = members.filter((m) => m.role === 'OWNER').length;
      if (members.length === 1) {
        // Only member: the organization goes with the account,
        // whatever the role (a sole non-owner cannot be left behind
        // either — nobody would administer the tenant).
        soleMemberOrgIds.push(membership.organizationId);
      } else if (membership.role === 'OWNER' && ownerCount === 1) {
        blocking.push({
          organizationId: membership.organizationId,
          organizationName: membership.organization.name,
          memberCount: members.length,
        });
      } else {
        leftOrganizationIds.push(membership.organizationId);
      }
    }

    if (blocking.length > 0) {
      throw new ConflictException({
        statusCode: 409,
        message:
          'You are the sole owner of organizations that still have ' +
          'other members. Transfer ownership or remove the members ' +
          'before deleting your account.',
        organizations: blocking,
      });
    }

    // Audit BEFORE deletion, in every organization involved. Rows in
    // organizations that survive remain as the trail; rows in deleted
    // organizations cascade away with them (unavoidable).
    for (const membership of memberships) {
      await this.audit.recordScoped({
        orgId: membership.organizationId,
        actorId: user.id,
        actorName: user.fullName,
        action: 'account.deleted',
        entity: 'user',
        entityId: user.id,
        metadata: {
          organizationDeleted: soleMemberOrgIds.includes(
            membership.organizationId,
          ),
        },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      for (const organizationId of soleMemberOrgIds) {
        await this.purgeOrganization(tx, organizationId);
      }
      // Memberships in surviving organizations (sole-member ones
      // already cascaded with their organization).
      await tx.membership.deleteMany({ where: { userId: auth.userId } });
      // Refresh tokens, auth tokens and the AI rate-limit row
      // cascade from the user.
      await tx.user.delete({ where: { id: auth.userId } });
    });

    return {
      deleted: true,
      deletedOrganizations: soleMemberOrgIds,
      leftOrganizations: leftOrganizationIds,
    };
  }

  /**
   * Delete an organization and its data. Most relations cascade from
   * Organization, but Product and StockMovement do not declare
   * onDelete: Cascade, and several tables restrict deletion of the
   * rows they reference (invoices/delivery notes/returns restrict
   * orders, order/purchase/return items restrict products, payslips
   * restrict employees). Delete the restricting tables first, in
   * dependency order, then the organization itself cascades the rest
   * (categories, customers, warehouses, suppliers, expenses,
   * notifications, audit events, promo codes, employees, counters…).
   */
  private async purgeOrganization(
    tx: TransactionClient,
    organizationId: string,
  ): Promise<void> {
    const where = { organizationId };
    await tx.stockMovement.deleteMany({ where });
    await tx.invoice.deleteMany({ where });
    await tx.deliveryNote.deleteMany({ where });
    await tx.customerReturn.deleteMany({ where });
    await tx.salesOrder.deleteMany({ where });
    await tx.purchaseOrder.deleteMany({ where });
    // Payslips cascade from the run; deleting runs first unblocks
    // the employee cascade.
    await tx.payrollRun.deleteMany({ where });
    await tx.product.deleteMany({ where });
    await tx.organization.delete({ where: { id: organizationId } });
  }
}
