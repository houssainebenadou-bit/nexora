import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  generateRefreshToken,
  getDummyPasswordHash,
  hashPassword,
  hashRefreshToken,
  REFRESH_SESSION_ABSOLUTE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  signAccessToken,
  verifyPassword,
} from './auth.crypto';
import {
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './auth.dto';
import { MailerService } from '../common/mailer';
import { AuditService } from '../audit/audit.service';
import { AuthContext, isUniqueConstraintError, Role, slugify } from '../common/common';
import { DEFAULT_WAREHOUSE_NAME } from '../stock/stock-helpers';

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
  emailVerifiedAt?: Date | string | null;
}

export interface SessionResult {
  body: {
    accessToken: string;
    user: { id: string; fullName: string; email: string; emailVerified: boolean };
    organization: { id: string; name: string; slug: string };
    role: Role;
    memberships: { organizationId: string; organizationName: string; role: Role }[];
  };
  refreshToken: string;
}

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';

export const PASSWORD_RESET_TTL_MS = 60 * 60_000; // 1 hour
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60_000; // 24 hours

type AuthTokenPurpose = 'PASSWORD_RESET' | 'EMAIL_VERIFICATION';

/** SHA-256 hex of a raw auth token; only the hash is ever stored. */
export function hashAuthToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

const GENERIC_FORGOT_MESSAGE =
  'If an account exists for this email, a password reset link has been sent.';

export const GENERIC_REGISTER_MESSAGE =
  'If this email can be registered, a verification link has been sent. ' +
  'Please verify your email address before signing in.';

export const EMAIL_NOT_VERIFIED_MESSAGE =
  'Please verify your email address before signing in. ' +
  'Check your inbox for the verification link, or request a new one.';

export interface RegisterResult {
  message: string;
  emailVerificationRequired: true;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
    private readonly mailer: MailerService = new MailerService(),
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
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        emailVerified: Boolean(user.emailVerifiedAt),
      },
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

  /**
   * Register a new organization + OWNER user. NO session is issued:
   * the account cannot sign in until the emailed verification link
   * is redeemed (login/refresh enforce this; the seeded demo user
   * is verified, so demo login is unaffected).
   *
   * Enumeration-safe: the response is the same generic message
   * whether the email is new, already registered-and-verified, or
   * already registered-but-unverified (in the last case a fresh
   * verification link is emailed, which is also the recovery path
   * for a lost first link). Password hashing runs before the
   * existence branch so timing does not obviously differ either.
   */
  async register(dto: RegisterDto): Promise<RegisterResult> {
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await hashPassword(dto.password);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (!existing.emailVerifiedAt) {
        await this.sendVerificationEmail(
          existing,
          await this.auditOrgId(existing.id),
        ).catch(() => undefined);
      }
      return {
        message: GENERIC_REGISTER_MESSAGE,
        emailVerificationRequired: true,
      };
    }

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
              // Unverified until the emailed link is redeemed; no
              // session is issued and login stays blocked until then.
              emailVerifiedAt: null,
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
      await this.audit.recordScoped({
        orgId: organization.id,
        actorId: user.id,
        actorName: user.fullName,
        action: 'auth.register',
        entity: 'organization',
        entityId: organization.id,
      });
      // Best-effort: a mail failure must never fail registration
      // (the public resend endpoint can send a fresh link).
      await this.sendVerificationEmail(user, organization.id).catch(
        () => undefined,
      );
      return {
        message: GENERIC_REGISTER_MESSAGE,
        emailVerificationRequired: true,
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        // Lost a registration race for this email/slug: same generic
        // response as every other register outcome (no enumeration).
        return {
          message: GENERIC_REGISTER_MESSAGE,
          emailVerificationRequired: true,
        };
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
    // Correct password but unverified email: no session. Revealing
    // this only after a correct password is not enumeration.
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_MESSAGE);
    }

    const memberships = await this.membershipsOf(user.id);
    const active = this.pickActive(user, memberships);
    await this.audit.recordScoped({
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
    // Sessions minted before verification was enforced (or for an
    // account since unverified) must not keep refreshing.
    if (!(stored.user as UserRow).emailVerifiedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_MESSAGE);
    }
    // Absolute session cap: rotation slides the 30-day TTL but the
    // chain may not outlive REFRESH_SESSION_ABSOLUTE_TTL_MS from the
    // login that started it. The origin is found by walking
    // replacedById links backwards (bounded; a missing createdAt or
    // a partial client degrades to this token's own creation time).
    let chainOriginCreatedAt =
      stored.createdAt instanceof Date ? stored.createdAt.getTime() : Date.now();
    let cursorId = stored.id as string;
    const findFirst = (
      this.prisma.refreshToken as {
        findFirst?: (args: unknown) => Promise<{
          id: string;
          createdAt?: Date;
        } | null>;
      }
    ).findFirst;
    if (typeof findFirst === 'function') {
      for (let hops = 0; hops < 1000; hops++) {
        const predecessor = await findFirst.call(this.prisma.refreshToken, {
          where: { replacedById: cursorId },
          select: { id: true, createdAt: true },
        });
        if (!predecessor) break;
        if (predecessor.createdAt instanceof Date) {
          chainOriginCreatedAt = predecessor.createdAt.getTime();
        }
        cursorId = predecessor.id;
      }
    }
    const absoluteDeadline =
      chainOriginCreatedAt + REFRESH_SESSION_ABSOLUTE_TTL_MS;
    if (Date.now() >= absoluteDeadline) {
      await this.prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException(
        'Session expired. Please sign in again.',
      );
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
          // Sliding TTL, never past the chain's absolute deadline.
          expiresAt: new Date(
            Math.min(Date.now() + REFRESH_TOKEN_TTL_MS, absoluteDeadline),
          ),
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
      await this.audit.recordScoped({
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
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        emailVerified: Boolean(user.emailVerifiedAt),
      },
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

  /**
   * Mint a single-use auth token: invalidate every still-unused token
   * of the same purpose for this user, store only the SHA-256 of the
   * new raw token, and return the raw token (it only ever travels by
   * email).
   */
  private async issueAuthToken(
    userId: string,
    purpose: AuthTokenPurpose,
    ttlMs: number,
  ): Promise<string> {
    const rawToken = randomBytes(32).toString('base64url');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.authToken.updateMany({
        where: { userId, purpose, usedAt: null },
        data: { usedAt: now },
      });
      await tx.authToken.create({
        data: {
          userId,
          purpose,
          tokenHash: hashAuthToken(rawToken),
          expiresAt: new Date(now.getTime() + ttlMs),
        },
      });
    });
    return rawToken;
  }

  /**
   * Look up a presented token and check purpose/expiry/single-use.
   * Every failure gets the same generic error so the response does
   * not distinguish unknown, expired and already-used tokens.
   */
  private async findUsableToken(rawToken: string, purpose: AuthTokenPurpose) {
    const stored = await this.prisma.authToken.findUnique({
      where: { tokenHash: hashAuthToken(rawToken) },
      include: { user: true },
    });
    const invalid = () =>
      new BadRequestException(
        purpose === 'PASSWORD_RESET'
          ? 'This password reset link is invalid or has expired.'
          : 'This email verification link is invalid or has expired.',
      );
    if (
      !stored ||
      stored.purpose !== purpose ||
      stored.usedAt ||
      stored.expiresAt.getTime() <= Date.now()
    ) {
      throw invalid();
    }
    return stored;
  }

  /** First organization of a user, for audit attribution (or null). */
  private async auditOrgId(userId: string): Promise<string | null> {
    const memberships = await this.membershipsOf(userId);
    return memberships[0]?.organizationId ?? null;
  }

  private async auditAuthEvent(
    user: { id: string; fullName: string },
    organizationId: string | null,
    action: string,
  ): Promise<void> {
    if (!organizationId) return;
    await this.audit.recordScoped({
      orgId: organizationId,
      actorId: user.id,
      actorName: user.fullName,
      action,
      entity: 'user',
      entityId: user.id,
    });
  }

  /** Issue a verification token and email it. Returns mail delivery. */
  private async sendVerificationEmail(
    user: { id: string; fullName: string; email: string },
    organizationId: string | null,
  ): Promise<boolean> {
    const rawToken = await this.issueAuthToken(
      user.id,
      'EMAIL_VERIFICATION',
      EMAIL_VERIFICATION_TTL_MS,
    );
    const result = await this.mailer.sendEmailVerification(user.email, rawToken);
    await this.auditAuthEvent(user, organizationId, 'auth.email_verification_sent');
    return result.delivered;
  }

  /**
   * Always resolves with the same generic message whether or not the
   * email is registered (no account enumeration in the response).
   * The mail send IS awaited: on serverless (Vercel) the instance
   * freezes once the response is sent, so a fire-and-forget SMTP
   * conversation is killed mid-flight and the reset email never
   * leaves. Trade-off: response latency for a registered email now
   * includes the SMTP round-trip (bounded by the mailer timeout),
   * which is a weak timing signal; the rate limiter on this route
   * keeps it from being probed at scale. Delivery failure still
   * returns the same generic message.
   */
  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      const rawToken = await this.issueAuthToken(
        user.id,
        'PASSWORD_RESET',
        PASSWORD_RESET_TTL_MS,
      );
      const result = await this.mailer
        .sendPasswordReset(user.email, rawToken)
        .catch(() => ({ delivered: false, reason: 'send_failed' as const }));
      if (!result.delivered) {
        // Reason class only — never the token or link.
        this.logger.warn(
          JSON.stringify({
            event: 'auth.password_reset_mail_not_delivered',
            reason: result.reason ?? 'send_failed',
          }),
        );
      }
      await this.auditAuthEvent(
        user,
        await this.auditOrgId(user.id),
        'auth.password_reset_requested',
      );
    }
    return { message: GENERIC_FORGOT_MESSAGE };
  }

  /**
   * Redeem a reset token: claim it atomically (single-use even under
   * concurrency), set the new password, revoke ALL refresh tokens so
   * every existing session dies, and mark the email verified (the
   * reset link proves control of the mailbox).
   */
  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const stored = await this.findUsableToken(dto.token, 'PASSWORD_RESET');
    const passwordHash = await hashPassword(dto.password);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.authToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count === 0) {
        throw new BadRequestException(
          'This password reset link is invalid or has expired.',
        );
      }
      // Any other outstanding reset links die with this one.
      await tx.authToken.updateMany({
        where: {
          userId: stored.userId,
          purpose: 'PASSWORD_RESET',
          usedAt: null,
        },
        data: { usedAt: now },
      });
      await tx.user.update({
        where: { id: stored.userId },
        data: {
          passwordHash,
          ...(stored.user.emailVerifiedAt
            ? {}
            : { emailVerifiedAt: now }),
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    await this.auditAuthEvent(
      stored.user,
      await this.auditOrgId(stored.userId),
      'auth.password_reset',
    );
    return { message: 'Password updated. Please sign in again.' };
  }

  /** Redeem a verification token and stamp emailVerifiedAt. */
  async verifyEmail(
    dto: VerifyEmailDto,
  ): Promise<{ emailVerified: true; message: string }> {
    const stored = await this.findUsableToken(dto.token, 'EMAIL_VERIFICATION');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.authToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count === 0) {
        throw new BadRequestException(
          'This email verification link is invalid or has expired.',
        );
      }
      if (!stored.user.emailVerifiedAt) {
        await tx.user.update({
          where: { id: stored.userId },
          data: { emailVerifiedAt: now },
        });
      }
    });
    await this.auditAuthEvent(
      stored.user,
      await this.auditOrgId(stored.userId),
      'auth.email_verified',
    );
    return { emailVerified: true, message: 'Email address verified.' };
  }

  /**
   * Public resend (login is blocked until verified, so the
   * authenticated resend alone would lock people out). Same generic
   * message whether the email is unknown, already verified, or
   * unverified-and-now-emailed — no enumeration.
   */
  async resendVerificationPublic(
    dto: ForgotPasswordDto,
  ): Promise<{ message: string }> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && !user.emailVerifiedAt) {
      await this.sendVerificationEmail(
        user,
        await this.auditOrgId(user.id),
      ).catch(() => undefined);
    }
    return { message: GENERIC_REGISTER_MESSAGE };
  }

  /**
   * Authenticated resend. `sent` is honest about mail delivery
   * (false when SMTP is unconfigured/failing); already-verified
   * accounts get sent=false with emailVerified=true.
   */
  async resendVerification(
    auth: AuthContext,
  ): Promise<{ emailVerified: boolean; sent: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!user) throw new UnauthorizedException('Authentication required.');
    if (user.emailVerifiedAt) return { emailVerified: true, sent: false };
    const sent = await this.sendVerificationEmail(user, auth.organizationId);
    return { emailVerified: false, sent };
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
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_MESSAGE);
    }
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
