import 'reflect-metadata';
import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthService } from './auth.service';
import { hashPassword, hashRefreshToken, verifyAccessToken } from './auth.crypto';

process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long';

const ORG_A = { id: 'org-a', name: 'Alpha', slug: 'alpha' };
const ORG_B = { id: 'org-b', name: 'Beta', slug: 'beta' };

function membership(org: typeof ORG_A, role = 'MEMBER') {
  return { organizationId: org.id, role, organization: org };
}

function makePrisma() {
  const tx = {
    organization: { create: jest.fn() },
    user: { create: jest.fn() },
    membership: { create: jest.fn() },
    warehouse: { create: jest.fn().mockResolvedValue({ id: 'wh-1' }) },
    refreshToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'rt-new' }),
      update: jest.fn().mockResolvedValue({}),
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
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

function makeService() {
  const { prisma, tx } = makePrisma();
  return { service: new AuthService(prisma as never), prisma, tx };
}

describe('AuthService.register', () => {
  it('creates user + organization + OWNER membership and a session', async () => {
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

    const session = await service.register({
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
    expect(session.body.role).toBe('OWNER');
    expect(session.body.organization.slug).toBe('alpha-sarl');
    expect(session.body.memberships).toEqual([
      { organizationId: 'org-a', organizationName: 'Alpha SARL', role: 'OWNER' },
    ]);
    const claims = verifyAccessToken(session.body.accessToken);
    expect(claims).toMatchObject({ sub: 'user-1', orgId: 'org-a', role: 'OWNER' });
    // Refresh token stored hashed only.
    const stored = prisma.refreshToken.create.mock.calls[0][0].data;
    expect(stored.tokenHash).toBe(hashRefreshToken(session.refreshToken));
    expect(stored.tokenHash).not.toBe(session.refreshToken);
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

  it('rejects a duplicate email with 409', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue({ id: 'existing' });
    await expect(
      service.register({
        fullName: 'Sara Benali',
        email: 'sara@example.com',
        password: 'password123',
        organizationName: 'Alpha',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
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
