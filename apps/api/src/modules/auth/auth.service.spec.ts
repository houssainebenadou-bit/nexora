import 'reflect-metadata';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  AuthService,
  GENERIC_REGISTER_MESSAGE,
  hashAuthToken,
} from './auth.service';
import {
  hashPassword,
  hashRefreshToken,
  verifyAccessToken,
  verifyPassword,
} from './auth.crypto';

process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long';

const ORG_A = { id: 'org-a', name: 'Alpha', slug: 'alpha' };
const ORG_B = { id: 'org-b', name: 'Beta', slug: 'beta' };

function membership(org: typeof ORG_A, role = 'MEMBER') {
  return { organizationId: org.id, role, organization: org };
}

function makePrisma() {
  const tx = {
    organization: { create: jest.fn() },
    user: { create: jest.fn(), update: jest.fn().mockResolvedValue({}) },
    membership: { create: jest.fn() },
    warehouse: { create: jest.fn().mockResolvedValue({ id: 'wh-1' }) },
    refreshToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'rt-new' }),
      update: jest.fn().mockResolvedValue({}),
    },
    authToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'at-1' }),
    },
  };
  const prisma = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    organization: { findUnique: jest.fn() },
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    refreshToken: {
      create: jest.fn().mockResolvedValue({ id: 'rt-1' }),
      findUnique: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    authToken: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'at-1' }),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

function makeService() {
  const { prisma, tx } = makePrisma();
  const audit = { record: jest.fn().mockResolvedValue(undefined), recordScoped: jest.fn().mockResolvedValue(undefined) };
  const mailer = {
    sendPasswordReset: jest.fn().mockResolvedValue({ delivered: true }),
    sendEmailVerification: jest.fn().mockResolvedValue({ delivered: true }),
  };
  const service = new AuthService(
    prisma as never,
    audit as never,
    mailer as never,
  );
  return { service, prisma, tx, audit, mailer };
}

describe('AuthService.register', () => {
  it('creates user + organization + OWNER membership, NO session before verification', async () => {
    const { service, prisma, tx } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.organization.findUnique.mockResolvedValue(null);
    tx.organization.create.mockResolvedValue({ ...ORG_A, name: 'Alpha SARL', slug: 'alpha-sarl' });
    tx.user.create.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      lastOrganizationId: 'org-a',
    });

    const result = await service.register({
      fullName: 'Sara Benali',
      email: 'Sara@Example.com',
      password: 'password123',
      organizationName: 'Alpha SARL',
    });

    expect(tx.organization.create).toHaveBeenCalledWith({
      data: { name: 'Alpha SARL', slug: 'alpha-sarl' },
    });
    const userData = tx.user.create.mock.calls[0][0].data;
    expect(userData.email).toBe('sara@example.com');
    expect(userData.passwordHash).toMatch(/^scrypt\$/);
    expect(userData.passwordHash).not.toContain('password123');
    expect(tx.membership.create).toHaveBeenCalledWith({
      data: { userId: 'user-1', organizationId: 'org-a', role: 'OWNER' },
    });
    // Generic response, no access/refresh token issued.
    expect(result).toEqual({
      message: GENERIC_REGISTER_MESSAGE,
      emailVerificationRequired: true,
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('adds a random suffix when the slug is taken', async () => {
    const { service, prisma, tx } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.organization.findUnique.mockResolvedValue(ORG_A);
    tx.organization.create.mockImplementation(async ({ data }: never) => ({
      id: 'org-new',
      ...(data as object),
    }));
    tx.user.create.mockResolvedValue({
      id: 'user-2',
      fullName: 'Omar',
      email: 'omar@example.com',
      lastOrganizationId: 'org-new',
    });
    await service.register({
      fullName: 'Omar Alaoui',
      email: 'omar@example.com',
      password: 'password123',
      organizationName: 'Alpha',
    });
    expect(tx.organization.create.mock.calls[0][0].data.slug).toMatch(
      /^alpha-[0-9a-f]{6}$/,
    );
  });

  it('duplicate email gets the same generic response (no enumeration)', async () => {
    const { service, prisma, tx, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue({
      id: 'existing',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      emailVerifiedAt: new Date(),
    });
    const result = await service.register({
      fullName: 'Sara Benali',
      email: 'sara@example.com',
        password: 'password123',
      organizationName: 'Alpha',
    });
    expect(result).toEqual({
      message: GENERIC_REGISTER_MESSAGE,
      emailVerificationRequired: true,
    });
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(mailer.sendEmailVerification).not.toHaveBeenCalled();
  });

  it('duplicate UNVERIFIED email re-sends the verification link, same generic response', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue({
      id: 'existing',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      emailVerifiedAt: null,
    });
    const result = await service.register({
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      password: 'password123',
      organizationName: 'Alpha',
    });
    expect(result.message).toBe(GENERIC_REGISTER_MESSAGE);
    expect(mailer.sendEmailVerification).toHaveBeenCalledTimes(1);
  });
});

describe('AuthService.login', () => {
  async function setupUser() {
    const { service, prisma, tx } = makeService();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      passwordHash: await hashPassword('password123'),
      emailVerifiedAt: new Date(),
      lastOrganizationId: 'org-b',
    });
    prisma.membership.findMany.mockResolvedValue([
      membership(ORG_A, 'ADMIN'),
      membership(ORG_B, 'VIEWER'),
    ]);
    return { service, prisma, tx };
  }

  it('activates lastOrganizationId when still a member', async () => {
    const { service } = await setupUser();
    const session = await service.login({
      email: 'SARA@example.com',
      password: 'password123',
    });
    expect(session.body.organization.id).toBe('org-b');
    expect(session.body.role).toBe('VIEWER');
    expect(session.body.memberships).toHaveLength(2);
  });

  it('falls back to the oldest membership when lastOrganizationId is stale', async () => {
    const { service, prisma } = await setupUser();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      passwordHash: await hashPassword('password123'),
      emailVerifiedAt: new Date(),
      lastOrganizationId: 'org-gone',
    });
    const session = await service.login({
      email: 'sara@example.com',
      password: 'password123',
    });
    expect(session.body.organization.id).toBe('org-a');
  });

  it('gives the same generic error for wrong password and unknown email', async () => {
    const { service, prisma } = await setupUser();
    await expect(
      service.login({ email: 'sara@example.com', password: 'wrong-password' }),
    ).rejects.toThrow('Invalid email or password.');
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.login({ email: 'ghost@example.com', password: 'password123' }),
    ).rejects.toThrow('Invalid email or password.');
    await expect(
      service.login({ email: 'ghost@example.com', password: 'password123' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AuthService.refresh', () => {
  const user = {
    id: 'user-1',
    fullName: 'Sara Benali',
    email: 'sara@example.com',
    emailVerifiedAt: new Date(),
    lastOrganizationId: 'org-a',
  };

  it('rotates the refresh token and links the replacement', async () => {
    const { service, prisma, tx } = makeService();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-old',
      userId: 'user-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);

    const session = await service.refresh('raw-old-token');
    expect(session.refreshToken).not.toBe('raw-old-token');
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'rt-old', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(tx.refreshToken.update).toHaveBeenCalledWith({
      where: { id: 'rt-old' },
      data: { replacedById: 'rt-new' },
    });
    expect(session.body.organization.id).toBe('org-a');
  });

  it('revokes ALL user tokens when a revoked token is reused', async () => {
    const { service, prisma } = makeService();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-old',
      userId: 'user-1',
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    await expect(service.refresh('stolen-token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('absolute cap: a chain older than 90 days cannot refresh', async () => {
    const { service, prisma } = makeService();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-current',
      userId: 'user-1',
      revokedAt: null,
      // Sliding TTL still valid...
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(Date.now() - 1000),
      user,
    });
    // ...but the chain origin (login) is 91 days old.
    prisma.refreshToken.findFirst
      .mockResolvedValueOnce({
        id: 'rt-origin',
        createdAt: new Date(Date.now() - 91 * 24 * 60 * 60_000),
      })
      .mockResolvedValueOnce(null);
    await expect(service.refresh('raw-token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'rt-current', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('rejects expired, unknown and missing tokens', async () => {
    const { service, prisma } = makeService();
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-old',
      userId: 'user-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() - 1000),
      user,
    });
    await expect(service.refresh('expired')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    prisma.refreshToken.findUnique.mockResolvedValue(null);
    await expect(service.refresh('unknown')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(service.refresh(undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe('AuthService.switchOrganization / logout', () => {
  it('switches to a member organization and persists lastOrganizationId', async () => {
    const { service, prisma } = makeService();
    prisma.membership.findMany.mockResolvedValue([
      membership(ORG_A, 'OWNER'),
      membership(ORG_B, 'MEMBER'),
    ]);
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      emailVerifiedAt: new Date(),
      lastOrganizationId: 'org-a',
    });
    const session = await service.switchOrganization(
      { userId: 'user-1', organizationId: 'org-a', role: 'OWNER' },
      'org-b',
      undefined,
    );
    expect(session.body.organization.id).toBe('org-b');
    expect(session.body.role).toBe('MEMBER');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { lastOrganizationId: 'org-b' },
    });
  });

  it('returns 404 for an organization the user does not belong to', async () => {
    const { service, prisma } = makeService();
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    await expect(
      service.switchOrganization(
        { userId: 'user-1', organizationId: 'org-a', role: 'OWNER' },
        'org-other-tenant',
        undefined,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('logout revokes the presented token and tolerates a missing one', async () => {
    const { service, prisma } = makeService();
    await service.logout('raw-token');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashRefreshToken('raw-token'), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    await expect(service.logout(undefined)).resolves.toBeUndefined();
  });
});

describe('AuthService email verification on register', () => {
  it('registers unverified, emails a hashed 24h token, returns generic message only', async () => {
    const { service, prisma, tx, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.organization.findUnique.mockResolvedValue(null);
    tx.organization.create.mockResolvedValue({ ...ORG_A });
    tx.user.create.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      emailVerifiedAt: null,
      lastOrganizationId: 'org-a',
    });

    const before = Date.now();
    const result = await service.register({
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      password: 'password123',
      organizationName: 'Alpha',
    });

    expect(tx.user.create.mock.calls[0][0].data.emailVerifiedAt).toBeNull();
    expect(result).toEqual({
      message: GENERIC_REGISTER_MESSAGE,
      emailVerificationRequired: true,
    });
    expect(mailer.sendEmailVerification).toHaveBeenCalledTimes(1);
    const [email, rawToken] = mailer.sendEmailVerification.mock.calls[0];
    expect(email).toBe('sara@example.com');
    // Prior unused tokens invalidated, only the hash stored.
    expect(tx.authToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', purpose: 'EMAIL_VERIFICATION', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    const stored = tx.authToken.create.mock.calls[0][0].data;
    expect(stored.purpose).toBe('EMAIL_VERIFICATION');
    expect(stored.tokenHash).toBe(hashAuthToken(rawToken));
    expect(stored.tokenHash).not.toBe(rawToken);
    const ttl = stored.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThan(23 * 60 * 60_000);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60_000 + 5_000);
  });

  it('register still succeeds when mail delivery fails', async () => {
    const { service, prisma, tx, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.organization.findUnique.mockResolvedValue(null);
    tx.organization.create.mockResolvedValue({ ...ORG_A });
    tx.user.create.mockResolvedValue({
      id: 'user-1',
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      emailVerifiedAt: null,
      lastOrganizationId: 'org-a',
    });
    mailer.sendEmailVerification.mockRejectedValue(new Error('smtp down'));
    const result = await service.register({
      fullName: 'Sara Benali',
      email: 'sara@example.com',
      password: 'password123',
      organizationName: 'Alpha',
    });
    expect(result.message).toBe(GENERIC_REGISTER_MESSAGE);
  });
});

describe('AuthService.forgotPassword / resetPassword', () => {
  const user = {
    id: 'user-1',
    fullName: 'Sara Benali',
    email: 'sara@example.com',
    emailVerifiedAt: null,
    lastOrganizationId: 'org-a',
  };

  it('forgot: same generic message for known and unknown emails, mail only for known', async () => {
    const { service, prisma, tx, mailer, audit } = makeService();
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    const known = await service.forgotPassword({ email: 'Sara@Example.com' });
    expect(mailer.sendPasswordReset).toHaveBeenCalledTimes(1);
    const [, rawToken] = mailer.sendPasswordReset.mock.calls[0];
    const stored = tx.authToken.create.mock.calls[0][0].data;
    expect(stored.purpose).toBe('PASSWORD_RESET');
    expect(stored.tokenHash).toBe(hashAuthToken(rawToken));
    const ttl = stored.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(59 * 60_000);
    expect(ttl).toBeLessThanOrEqual(60 * 60_000 + 5_000);
    expect(audit.recordScoped).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset_requested' }),
    );

    prisma.user.findUnique.mockResolvedValue(null);
    const unknown = await service.forgotPassword({ email: 'ghost@example.com' });
    expect(unknown).toEqual(known);
    expect(mailer.sendPasswordReset).toHaveBeenCalledTimes(1);
  });

  it('forgot: awaits the mail send before responding (serverless freeze)', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    let releaseMail!: (value: { delivered: boolean }) => void;
    mailer.sendPasswordReset.mockReturnValue(
      new Promise((resolve) => {
        releaseMail = resolve;
      }),
    );
    let responded = false;
    const pending = service
      .forgotPassword({ email: 'sara@example.com' })
      .then((result) => {
        responded = true;
        return result;
      });
    // Let token issuance run; response must still be pending.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(mailer.sendPasswordReset).toHaveBeenCalledTimes(1);
    expect(responded).toBe(false);
    releaseMail({ delivered: true });
    await expect(pending).resolves.toEqual({
      message: expect.stringContaining('If an account exists'),
    });
    expect(responded).toBe(true);
  });

  it('forgot: mail failure still returns the same generic message', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    mailer.sendPasswordReset.mockResolvedValue({
      delivered: false,
      reason: 'send_failed',
    });
    await expect(
      service.forgotPassword({ email: 'sara@example.com' }),
    ).resolves.toEqual({
      message: expect.stringContaining('If an account exists'),
    });
    mailer.sendPasswordReset.mockRejectedValue(new Error('smtp down'));
    await expect(
      service.forgotPassword({ email: 'sara@example.com' }),
    ).resolves.toEqual({
      message: expect.stringContaining('If an account exists'),
    });
  });

  it('reset: claims token, sets password, revokes all refresh tokens, verifies email', async () => {
    const { service, prisma, tx, audit } = makeService();
    prisma.authToken.findUnique.mockResolvedValue({
      id: 'at-1',
      userId: 'user-1',
      purpose: 'PASSWORD_RESET',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);

    await service.resetPassword({ token: 'raw-reset-token', password: 'new-password-1' });

    expect(prisma.authToken.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashAuthToken('raw-reset-token') },
      include: { user: true },
    });
    expect(tx.authToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'at-1', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    const userUpdate = tx.user.update.mock.calls[0][0];
    expect(userUpdate.where).toEqual({ id: 'user-1' });
    expect(userUpdate.data.emailVerifiedAt).toBeInstanceOf(Date);
    await expect(
      verifyPassword('new-password-1', userUpdate.data.passwordHash),
    ).resolves.toBe(true);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.recordScoped).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset' }),
    );
  });

  it('reset: rejects expired, used, wrong-purpose and unknown tokens generically', async () => {
    const { service, prisma } = makeService();
    const base = {
      id: 'at-1',
      userId: 'user-1',
      purpose: 'PASSWORD_RESET',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    };
    for (const stored of [
      { ...base, expiresAt: new Date(Date.now() - 1000) },
      { ...base, usedAt: new Date() },
      { ...base, purpose: 'EMAIL_VERIFICATION' },
      null,
    ]) {
      prisma.authToken.findUnique.mockResolvedValue(stored);
      await expect(
        service.resetPassword({ token: 'whatever-token', password: 'new-password-1' }),
      ).rejects.toThrow('This password reset link is invalid or has expired.');
    }
  });

  it('reset: losing the atomic claim (concurrent use) is rejected', async () => {
    const { service, prisma, tx } = makeService();
    prisma.authToken.findUnique.mockResolvedValue({
      id: 'at-1',
      userId: 'user-1',
      purpose: 'PASSWORD_RESET',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    tx.authToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.resetPassword({ token: 'raw-reset-token', password: 'new-password-1' }),
    ).rejects.toThrow('invalid or has expired');
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

describe('AuthService.verifyEmail / resendVerification / me', () => {
  const user = {
    id: 'user-1',
    fullName: 'Sara Benali',
    email: 'sara@example.com',
    emailVerifiedAt: null,
    lastOrganizationId: 'org-a',
  };
  const auth = { userId: 'user-1', organizationId: 'org-a', role: 'OWNER' as const };

  it('verify: stamps emailVerifiedAt and audits', async () => {
    const { service, prisma, tx, audit } = makeService();
    prisma.authToken.findUnique.mockResolvedValue({
      id: 'at-1',
      userId: 'user-1',
      purpose: 'EMAIL_VERIFICATION',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    const result = await service.verifyEmail({ token: 'raw-verify-token' });
    expect(result.emailVerified).toBe(true);
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { emailVerifiedAt: expect.any(Date) },
    });
    expect(audit.recordScoped).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.email_verified' }),
    );
  });

  it('verify: rejects a password-reset token', async () => {
    const { service, prisma } = makeService();
    prisma.authToken.findUnique.mockResolvedValue({
      id: 'at-1',
      userId: 'user-1',
      purpose: 'PASSWORD_RESET',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    await expect(
      service.verifyEmail({ token: 'raw-reset-token' }),
    ).rejects.toThrow('This email verification link is invalid or has expired.');
  });

  it('resend: sends a fresh token when unverified, no-op when verified', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(user);
    await expect(service.resendVerification(auth)).resolves.toEqual({
      emailVerified: false,
      sent: true,
    });
    expect(mailer.sendEmailVerification).toHaveBeenCalledTimes(1);

    prisma.user.findUnique.mockResolvedValue({
      ...user,
      emailVerifiedAt: new Date(),
    });
    await expect(service.resendVerification(auth)).resolves.toEqual({
      emailVerified: true,
      sent: false,
    });
    expect(mailer.sendEmailVerification).toHaveBeenCalledTimes(1);
  });

  it('resend: reports sent=false honestly when mail is undelivered', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(user);
    mailer.sendEmailVerification.mockResolvedValue({
      delivered: false,
      reason: 'not_configured',
    });
    await expect(service.resendVerification(auth)).resolves.toEqual({
      emailVerified: false,
      sent: false,
    });
  });

  it('me exposes emailVerified; login IS blocked when unverified', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      passwordHash: await hashPassword('password123'),
    });
    prisma.organization.findUnique.mockResolvedValue(ORG_A);
    prisma.membership.findMany.mockResolvedValue([membership(ORG_A, 'OWNER')]);
    const me = await service.me(auth);
    expect(me.user.emailVerified).toBe(false);
    await expect(
      service.login({
        email: 'sara@example.com',
      password: 'password123',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('public resend: generic message for unknown/verified, mail only for unverified', async () => {
    const { service, prisma, mailer } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.resendVerificationPublic({ email: 'ghost@example.com' }),
    ).resolves.toEqual({ message: GENERIC_REGISTER_MESSAGE });
    expect(mailer.sendEmailVerification).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue(user); // unverified
    await expect(
      service.resendVerificationPublic({ email: 'sara@example.com' }),
    ).resolves.toEqual({ message: GENERIC_REGISTER_MESSAGE });
    expect(mailer.sendEmailVerification).toHaveBeenCalledTimes(1);
  });
});
