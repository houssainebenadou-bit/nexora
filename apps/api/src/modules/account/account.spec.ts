import 'reflect-metadata';
import { ConflictException, UnauthorizedException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AccountService } from './account.service';
import { AccountController } from './account.controller';
import { hashPassword } from '../auth/auth.crypto';

const AUTH = { userId: 'user-1', organizationId: 'org-a', role: 'OWNER' as const };

function makePrisma() {
  const purgeModels = [
    'stockMovement',
    'invoice',
    'deliveryNote',
    'customerReturn',
    'salesOrder',
    'purchaseOrder',
    'payrollRun',
    'product',
  ] as const;
  const tx: Record<string, unknown> = {
    membership: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    user: { delete: jest.fn().mockResolvedValue({}) },
    organization: { delete: jest.fn().mockResolvedValue({}) },
  };
  for (const model of purgeModels) {
    tx[model] = { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) };
  }
  const prisma = {
    user: { findUnique: jest.fn() },
    membership: { findMany: jest.fn() },
    auditEvent: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    // Identity path must stay unscoped (cross-org own data): if the
    // service ever scopes to the current org, this blows up.
    withOrganization: jest.fn(async () => {
      throw new Error('account paths must not scope to one org');
    }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined), recordScoped: jest.fn().mockResolvedValue(undefined) };
  const service = new AccountService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

async function userRow() {
  return {
    id: 'user-1',
    fullName: 'Sara Benali',
    email: 'sara@example.com',
    passwordHash: await hashPassword('password123'),
    emailVerifiedAt: new Date('2026-12-01T00:00:00Z'),
    lastOrganizationId: 'org-a',
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };
}

describe('AccountService.exportData', () => {
  it('exports profile, memberships and own audit events — never secrets', async () => {
    const { service, prisma } = makePrisma();
    const user = await userRow();
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.membership.findMany.mockResolvedValue([
      {
        organizationId: 'org-a',
        role: 'OWNER',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        organization: {
          id: 'org-a',
          name: 'Alpha',
          slug: 'alpha',
          legalName: null,
          ice: null,
          taxId: null,
          rc: null,
          address: null,
          phone: null,
          createdAt: new Date('2026-11-01T00:00:00Z'),
        },
      },
    ]);
    prisma.auditEvent.findMany.mockResolvedValue([
      {
        id: 'ev-1',
        organizationId: 'org-a',
        action: 'auth.login',
        entity: 'user',
        entityId: 'user-1',
        metadata: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ]);

    const data = await service.exportData(AUTH);
    expect(data.user).toMatchObject({
      id: 'user-1',
      email: 'sara@example.com',
      emailVerified: true,
    });
    expect(data.memberships).toHaveLength(1);
    expect(data.memberships[0].organization.name).toBe('Alpha');
    expect(data.auditEvents).toHaveLength(1);
    // The profile query selects safe fields only.
    const select = prisma.user.findUnique.mock.calls[0][0].select;
    expect(select.passwordHash).toBeUndefined();
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain(user.passwordHash);
    expect(serialized).not.toContain('tokenHash');
    expect(serialized).not.toContain('refreshToken');
    expect(prisma.withOrganization).not.toHaveBeenCalled();
    // Audit export is scoped to the actor.
    expect(prisma.auditEvent.findMany.mock.calls[0][0].where).toEqual({
      actorId: 'user-1',
    });
  });
});

describe('AccountService.deleteAccount', () => {
  it('rejects a wrong password confirmation', async () => {
    const { service, prisma } = makePrisma();
    prisma.user.findUnique.mockResolvedValue(await userRow());
    await expect(service.deleteAccount(AUTH, 'wrong-password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('409 listing orgs where sole owner with other members', async () => {
    const { service, prisma } = makePrisma();
    prisma.user.findUnique.mockResolvedValue(await userRow());
    prisma.membership.findMany
      .mockResolvedValueOnce([
        {
          organizationId: 'org-a',
          role: 'OWNER',
          organization: { id: 'org-a', name: 'Alpha' },
        },
      ])
      .mockResolvedValueOnce([
        { userId: 'user-1', role: 'OWNER' },
        { userId: 'user-2', role: 'MEMBER' },
      ]);
    try {
      await service.deleteAccount(AUTH, 'password123');
      throw new Error('expected 409');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      const body = (error as ConflictException).getResponse() as {
        organizations: unknown[];
      };
      expect(body.organizations).toEqual([
        { organizationId: 'org-a', organizationName: 'Alpha', memberCount: 2 },
      ]);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deletes sole-member org (purge order), leaves shared org, deletes user, audits first', async () => {
    const { service, prisma, tx, audit } = makePrisma();
    prisma.user.findUnique.mockResolvedValue(await userRow());
    prisma.membership.findMany
      .mockResolvedValueOnce([
        {
          organizationId: 'org-a',
          role: 'OWNER',
          organization: { id: 'org-a', name: 'Alpha' },
        },
        {
          organizationId: 'org-b',
          role: 'MEMBER',
          organization: { id: 'org-b', name: 'Beta' },
        },
      ])
      // org-a members: only the user
      .mockResolvedValueOnce([{ userId: 'user-1', role: 'OWNER' }])
      // org-b members: user + another owner
      .mockResolvedValueOnce([
        { userId: 'user-1', role: 'MEMBER' },
        { userId: 'user-2', role: 'OWNER' },
      ]);

    const result = await service.deleteAccount(AUTH, 'password123');
    expect(result).toEqual({
      deleted: true,
      deletedOrganizations: ['org-a'],
      leftOrganizations: ['org-b'],
    });

    expect(prisma.withOrganization).not.toHaveBeenCalled();
    // Audit recorded for both orgs before the transaction ran.
    expect(audit.recordScoped).toHaveBeenCalledTimes(2);
    expect(audit.recordScoped).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'org-b',
        action: 'account.deleted',
        metadata: { organizationDeleted: false },
      }),
    );
    expect(
      (audit.recordScoped as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan(
      (prisma.$transaction as jest.Mock).mock.invocationCallOrder[0],
    );

    // Restricting tables purged for org-a only, then org, then user.
    for (const model of [
      'stockMovement',
      'invoice',
      'deliveryNote',
      'customerReturn',
      'salesOrder',
      'purchaseOrder',
      'payrollRun',
      'product',
    ]) {
      expect(
        (tx[model] as { deleteMany: jest.Mock }).deleteMany,
      ).toHaveBeenCalledWith({ where: { organizationId: 'org-a' } });
    }
    expect(
      (tx.organization as { delete: jest.Mock }).delete,
    ).toHaveBeenCalledWith({ where: { id: 'org-a' } });
    expect(
      (tx.membership as { deleteMany: jest.Mock }).deleteMany,
    ).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect((tx.user as { delete: jest.Mock }).delete).toHaveBeenCalledWith({
      where: { id: 'user-1' },
    });
  });

  it('owner may leave when another owner remains', async () => {
    const { service, prisma } = makePrisma();
    prisma.user.findUnique.mockResolvedValue(await userRow());
    prisma.membership.findMany
      .mockResolvedValueOnce([
        {
          organizationId: 'org-a',
          role: 'OWNER',
          organization: { id: 'org-a', name: 'Alpha' },
        },
      ])
      .mockResolvedValueOnce([
        { userId: 'user-1', role: 'OWNER' },
        { userId: 'user-2', role: 'OWNER' },
      ]);
    const result = await service.deleteAccount(AUTH, 'password123');
    expect(result.deletedOrganizations).toEqual([]);
    expect(result.leftOrganizations).toEqual(['org-a']);
  });
});

describe('AccountController', () => {
  it('export sets attachment headers; delete is rate-limited and clears cookie', async () => {
    const account = {
      exportData: jest.fn().mockResolvedValue({ user: { id: 'user-1' } }),
      deleteAccount: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const limiter = {
      assertAccountDeleteAllowed: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new AccountController(
      account as never,
      limiter as never,
    );
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    } as never;

    await controller.exportData(AUTH, res);
    expect(headers['Content-Disposition']).toContain(
      'nexora-account-export.json',
    );

    const result = await controller.deleteAccount(
      AUTH,
      { password: 'password123' },
      res,
    );
    expect(result).toEqual({ deleted: true });
    expect(limiter.assertAccountDeleteAllowed).toHaveBeenCalledWith('user-1');
    expect(headers['Set-Cookie']).toContain('refresh_token=;');
    expect(headers['Set-Cookie']).toContain('Max-Age=0');
  });
});
