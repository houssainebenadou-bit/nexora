import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  generateRefreshToken,
  getDummyPasswordHash,
  hashPassword,
  hashRefreshToken,
  REFRESH_TOKEN_TTL_MS,
  signAccessToken,
  verifyPassword,
} from './auth.crypto';
import { LoginDto, RegisterDto } from './auth.dto';
import { AuditService } from './audit.service';
import { AuthContext, isUniqueConstraintError, Role, slugify } from './common';
import { DEFAULT_WAREHOUSE_NAME } from './stock-helpers';

interface MembershipWithOrg {
  organizationId: string;
  role: string;
  organization: { id: string; name: string; slug: string };
}

interface UserRow {
  id: string;
  fullName: string;
  email: string;
  lastOrganizationId?: string | null;
}

export interface SessionResult {
  body: {
    accessToken: string;
    user: { id: string; fullName: string; email: string };
    organization: { id: string; name: string; slug: string };
    role: Role;
    memberships: { organizationId: string; organizationName: string; role: Role }[];
  };
  refreshToken: string;
}

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  private membershipsOf(userId: string): Promise<MembershipWithOrg[]> {
    return this.prisma.membership.findMany({
      where: { userId },
      include: { organization: { select: { id: true, name: true, slug: true } } },
      orderBy: { createdAt: 'asc' },
    }) as Promise<MembershipWithOrg[]>;
  }

  private pickActive(
    user: UserRow,
    memberships: MembershipWithOrg[],
  ): MembershipWithOrg {
    if (memberships.length === 0) {
      throw new ForbiddenException(
        'This account does not belong to any organization.',
      );
    }
    return (
      memberships.find((m) => m.organizationId === user.lastOrganizationId) ??
      memberships[0]
    );
  }

  private sessionBody(
    user: UserRow,
    memberships: MembershipWithOrg[],
    active: MembershipWithOrg,
  ): SessionResult['body'] {
    return {
      accessToken: signAccessToken({
        sub: user.id,
        orgId: active.organizationId,
        role: active.role as Role,
      }),
      user: { id: user.id, fullName: user.fullName, email: user.email },
      organization: {
        id: active.organization.id,
        name: active.organization.name,
        slug: active.organization.slug,
      },
      role: active.role as Role,
      memberships: memberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organization.name,
        role: m.role as Role,
      })),
    };
  }

  /** Create a fresh refresh token row and build the session payload. */
  private async issueSession(
    user: UserRow,
    memberships: MembershipWithOrg[],
    active: MembershipWithOrg,
  ): Promise<SessionResult> {
    const refreshToken = generateRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    });
    return { body: this.sessionBody(user, memberships, active), refreshToken };
  }

  async register(dto: RegisterDto): Promise<SessionResult> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists.');
    }
    const passwordHash = await hashPassword(dto.password);

    // Slug from the organization name, random suffix on collision.
    const baseSlug = slugify(dto.organizationName);
    let slug = baseSlug;
    if (await this.prisma.organization.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${randomBytes(3).toString('hex')}`;
    }

    try {
      const { user, organization } = await this.prisma.$transaction(
        async (tx) => {
          const organization = await tx.organization.create({
            data: { name: dto.organizationName, slug },
          });
          const user = await tx.user.create({
            data: {
              fullName: dto.fullName,
              email,
              passwordHash,
              lastOrganizationId: organization.id,
            },
          });
          await tx.membership.create({
            data: { userId: user.id, organizationId: organization.id, role: 'OWNER' },
          });
          // Every organization starts with a default warehouse so stock
          // always has somewhere to live.
          await tx.warehouse.create({
            data: {
              organizationId: organization.id,
              name: DEFAULT_WAREHOUSE_NAME,
              isDefault: true,
            },
          });
          return { user, organization };
        },
      );
      const memberships: MembershipWithOrg[] = [
        {
          organizationId: organization.id,
          role: 'OWNER',
          organization: {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
          },
        },
      ];
      await this.audit.record(this.prisma, {
        orgId: organization.id,
        actorId: user.id,
        actorName: user.fullName,
        action: 'auth.register',
        entity: 'organization',
        entityId: organization.id,
      });
      return this.issueSession(user, memberships, memberships[0]);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }
  }

  async login(dto: LoginDto): Promise<SessionResult> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Verify against a dummy hash when the user is absent so timing and
    // the error message reveal nothing about registered emails.
    const ok = await verifyPassword(
      dto.password,
      user?.passwordHash ?? getDummyPasswordHash(),
    );
    if (!user || !ok) throw new UnauthorizedException(GENERIC_LOGIN_ERROR);

    const memberships = await this.membershipsOf(user.id);
    const active = this.pickActive(user, memberships);
    await this.audit.record(this.prisma, {
      orgId: active.organizationId,
      actorId: user.id,
      actorName: user.fullName,
      action: 'auth.login',
      entity: 'user',
      entityId: user.id,
    });
    return this.issueSession(user, memberships, active);
  }

  async refresh(rawToken: string | undefined): Promise<SessionResult> {
    if (!rawToken) throw new UnauthorizedException('Session expired. Please sign in again.');
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(rawToken) },
      include: { user: true },
    });
    if (!stored) {
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }
    if (stored.revokedAt) {
      // Reuse of a rotated/revoked token: treat as theft and revoke
      // every refresh token of this user.
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }
    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }

    const user = stored.user as UserRow;
    const memberships = await this.membershipsOf(user.id);
    const active = this.pickActive(user, memberships);

    // Rotation: claim the old token atomically (a concurrent refresh
    // with the same token loses), then issue its replacement.
    const refreshToken = generateRefreshToken();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new UnauthorizedException('Session expired. Please sign in again.');
      }
      const replacement = await tx.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(refreshToken),
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
        },
      });
      await tx.refreshToken.update({
        where: { id: stored.id },
        data: { replacedById: replacement.id },
      });
    });
    return { body: this.sessionBody(user, memberships, active), refreshToken };
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const tokenHash = hashRefreshToken(rawToken);
    // Look the session up first so the logout can be audited against
    // the user's organization; revocation itself stays idempotent.
    let stored: {
      userId: string;
      revokedAt: Date | null;
      user?: { fullName: string; lastOrganizationId: string | null } | null;
    } | null = null;
    try {
      stored = await this.prisma.refreshToken.findUnique({
        where: { tokenHash },
        include: {
          user: { select: { fullName: true, lastOrganizationId: true } },
        },
      });
    } catch {
      stored = null;
    }
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const organizationId = stored?.user?.lastOrganizationId;
    if (stored && !stored.revokedAt && organizationId) {
      await this.audit.record(this.prisma, {
        orgId: organizationId,
        actorId: stored.userId,
        actorName: stored.user?.fullName ?? null,
        action: 'auth.logout',
        entity: 'user',
        entityId: stored.userId,
      });
    }
  }

  async me(auth: AuthContext) {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    const organization = await this.prisma.organization.findUnique({
      where: { id: auth.organizationId },
    });
    if (!user || !organization) {
      throw new UnauthorizedException('Authentication required.');
    }
    const memberships = await this.membershipsOf(user.id);
    return {
      user: { id: user.id, fullName: user.fullName, email: user.email },
      organization: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      },
      role: auth.role,
      memberships: memberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organization.name,
        role: m.role as Role,
      })),
    };
  }

  async switchOrganization(
    auth: AuthContext,
    organizationId: string,
    rawRefreshToken: string | undefined,
  ): Promise<SessionResult> {
    const memberships = await this.membershipsOf(auth.userId);
    const active = memberships.find((m) => m.organizationId === organizationId);
    // Not a member (or organization does not exist): 404, no leakage.
    if (!active) throw new NotFoundException('Organization not found.');
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!user) throw new UnauthorizedException('Authentication required.');
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastOrganizationId: organizationId },
    });
    // Rotate the presented refresh token when it is still valid, so the
    // switch does not leave extra live sessions behind.
    if (rawRefreshToken) {
      await this.prisma.refreshToken.updateMany({
        where: {
          tokenHash: hashRefreshToken(rawRefreshToken),
          userId: user.id,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
    }
    return this.issueSession(
      { ...user, lastOrganizationId: organizationId },
      memberships,
      active,
    );
  }
}
