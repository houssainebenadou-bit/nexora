import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { MembersService, OrganizationService } from './members.service';
import { AuthContext } from '../common/common';

const ORG_ID = 'org-1';
const ownerAuth: AuthContext = { userId: 'owner-1', organizationId: ORG_ID, role: 'OWNER' };
const adminAuth: AuthContext = { userId: 'admin-1', organizationId: ORG_ID, role: 'ADMIN' };

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

function membership(userId: string, role: string) {
  return {
    id: `m-${userId}`,
    userId,
    organizationId: ORG_ID,
    role,
    createdAt: new Date(),
    user: { fullName: `User ${userId}`, email: `${userId}@example.com` },
  };
}

function make() {
  const prisma = scoped({
    membership: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn().mockResolvedValue({}),
      count: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn(), update: jest.fn() },
  });
  return { service: new MembersService(prisma as never), prisma };
}

describe('MembersService', () => {
  it('lists members with joinedAt', async () => {
    const { service, prisma } = make();
    prisma.membership.findMany.mockResolvedValue([membership('owner-1', 'OWNER')]);
    const result = await service.list(ORG_ID);
    expect(result[0]).toMatchObject({
      userId: 'owner-1',
      role: 'OWNER',
      email: 'owner-1@example.com',
    });
    expect(result[0].joinedAt).toBeInstanceOf(Date);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
    );
    expect(prisma.membership.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
    });
  });

  it('adds an existing user; 404 unknown email, 409 already member', async () => {
    const { service, prisma } = make();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.add(adminAuth, { email: 'ghost@example.com', role: 'MEMBER' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findUnique.mockResolvedValue({ id: 'user-9' });
    prisma.membership.findFirst.mockResolvedValue({ id: 'm-existing' });
    await expect(
      service.add(adminAuth, { email: 'user-9@example.com', role: 'MEMBER' }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.membership.findFirst.mockResolvedValue(null);
    prisma.membership.create.mockResolvedValue(membership('user-9', 'MEMBER'));
    const added = await service.add(adminAuth, {
      email: 'User-9@Example.com',
      role: 'MEMBER',
    });
    expect(added.role).toBe('MEMBER');
    expect(prisma.user.findUnique).toHaveBeenLastCalledWith({
      where: { email: 'user-9@example.com' },
    });
  });

  it('an ADMIN cannot grant OWNER, an OWNER can', async () => {
    const { service, prisma } = make();
    await expect(
      service.add(adminAuth, { email: 'x@example.com', role: 'OWNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({ id: 'user-9' });
    prisma.membership.findFirst.mockResolvedValue(null);
    prisma.membership.create.mockResolvedValue(membership('user-9', 'OWNER'));
    await expect(
      service.add(ownerAuth, { email: 'x@example.com', role: 'OWNER' }),
    ).resolves.toMatchObject({ role: 'OWNER' });
  });

  it('protects the last OWNER from demotion', async () => {
    const { service, prisma } = make();
    prisma.membership.findFirst.mockResolvedValue(membership('owner-1', 'OWNER'));
    prisma.membership.count.mockResolvedValue(1);
    await expect(
      service.updateRole(ownerAuth, 'owner-1', 'ADMIN'),
    ).rejects.toThrow(/last owner/);
    expect(prisma.membership.update).not.toHaveBeenCalled();

    prisma.membership.count.mockResolvedValue(2);
    prisma.membership.update.mockResolvedValue(membership('owner-1', 'ADMIN'));
    await expect(
      service.updateRole(ownerAuth, 'owner-1', 'ADMIN'),
    ).resolves.toMatchObject({ role: 'ADMIN' });
  });

  it('returns 404 for a member of another tenant', async () => {
    const { service, prisma } = make();
    prisma.membership.findFirst.mockResolvedValue(null);
    await expect(
      service.updateRole(ownerAuth, 'user-of-other-org', 'MEMBER'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.remove(ownerAuth, 'user-of-other-org'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.membership.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG_ID, userId: 'user-of-other-org' },
      }),
    );
  });

  it('cannot remove self or the last owner; ADMIN cannot remove an owner', async () => {
    const { service, prisma } = make();
    await expect(service.remove(ownerAuth, 'owner-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );

    prisma.membership.findFirst.mockResolvedValue(membership('owner-2', 'OWNER'));
    await expect(service.remove(adminAuth, 'owner-2')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    prisma.membership.count.mockResolvedValue(1);
    await expect(service.remove(ownerAuth, 'owner-2')).rejects.toThrow(/last owner/);

    prisma.membership.findFirst.mockResolvedValue(membership('member-1', 'MEMBER'));
    await expect(service.remove(adminAuth, 'member-1')).resolves.toEqual({
      userId: 'member-1',
      removed: true,
    });
    expect(prisma.membership.delete).toHaveBeenCalledWith({
      where: { id: 'm-member-1' },
    });
  });
});

describe('OrganizationService', () => {
  it('gets and renames the tenant organization (slug unchanged)', async () => {
    const { prisma } = make();
    const service = new OrganizationService(prisma as never);
    prisma.organization.findUnique.mockResolvedValue({
      id: ORG_ID,
      name: 'Alpha',
      slug: 'alpha',
    });
    await expect(service.get(ORG_ID)).resolves.toMatchObject({ slug: 'alpha' });

    prisma.organization.update.mockResolvedValue({
      id: ORG_ID,
      name: 'Alpha Groupe',
      slug: 'alpha',
    });
    await expect(service.update(ORG_ID, 'Alpha Groupe')).resolves.toMatchObject({
      name: 'Alpha Groupe',
      slug: 'alpha',
    });
    expect(prisma.organization.update.mock.calls[0][0].data).toEqual({
      name: 'Alpha Groupe',
    });
  });
});
