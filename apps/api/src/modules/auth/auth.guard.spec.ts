import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthGuard } from './auth.guard';
import { signAccessToken } from './auth.crypto';
import { hasPermission, IS_PUBLIC_KEY, Permission, PERMISSIONS_KEY, Role } from '../common/common';

process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long';

function makeGuard(options: {
  isPublic?: boolean;
  permissions?: Permission[];
  membershipRole?: Role | null;
}) {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => {
      if (key === IS_PUBLIC_KEY) return options.isPublic ?? false;
      if (key === PERMISSIONS_KEY) return options.permissions;
      return undefined;
    }),
  };
  const prisma: Record<string, unknown> = {
    membership: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.membershipRole === null
            ? null
            : { role: options.membershipRole ?? 'MEMBER' },
        ),
    },
  };
  prisma.withOrganization = jest.fn(
    async (_org: string, fn: (t: unknown) => unknown) => fn(prisma),
  );
  const guard = new AuthGuard(reflector as never, prisma as never);
  return { guard, prisma };
}

function contextWith(token?: string) {
  const request: Record<string, unknown> = {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  };
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  };
  return { context: context as never, request };
}

const tokenFor = (role: Role) =>
  signAccessToken({ sub: 'user-1', orgId: 'org-1', role });

describe('AuthGuard', () => {
  it('lets public routes through without a token', async () => {
    const { guard } = makeGuard({ isPublic: true });
    const { context } = contextWith();
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects missing/invalid tokens with 401', async () => {
    const { guard } = makeGuard({ permissions: ['read'] });
    await expect(guard.canActivate(contextWith().context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(contextWith('not-a-token').context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects tokens whose membership no longer exists (cross-tenant / removed)', async () => {
    const { guard, prisma } = makeGuard({
      permissions: ['read'],
      membershipRole: null,
    });
    await expect(
      guard.canActivate(contextWith(tokenFor('OWNER')).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect((prisma as any).membership.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', organizationId: 'org-1' },
      select: { role: true },
    });
  });

  it('uses the role from the database, not the token claim', async () => {
    // Token says VIEWER, membership was promoted to ADMIN since.
    const { guard } = makeGuard({
      permissions: ['products:update'],
      membershipRole: 'ADMIN',
    });
    const { context, request } = contextWith(tokenFor('VIEWER'));
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.auth).toEqual({
      userId: 'user-1',
      organizationId: 'org-1',
      role: 'ADMIN',
    });
  });

  it('fails closed when a non-public endpoint declares no permission', async () => {
    const { guard } = makeGuard({ permissions: undefined });
    await expect(
      guard.canActivate(contextWith(tokenFor('OWNER')).context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['VIEWER', 'products:create'],
    ['VIEWER', 'ai:ask'],
    ['MEMBER', 'products:update'],
    ['MEMBER', 'categories:manage'],
    ['MEMBER', 'orders:cancel'],
    ['ADMIN', 'members:role-change'],
    ['ADMIN', 'organization:update'],
    ['VIEWER', 'warehouses:manage'],
    ['VIEWER', 'invoices:create'],
    ['MEMBER', 'warehouses:manage'],
    ['MEMBER', 'purchases:approve'],
    ['MEMBER', 'invoices:cancel'],
    ['MEMBER', 'audit:read'],
    ['MEMBER', 'organization:settings'],
    ['ADMIN', 'backup:manage'],
  ] as [Role, Permission][])('denies %s the %s permission with 403', async (role, permission) => {
    const { guard } = makeGuard({ permissions: [permission], membershipRole: role });
    await expect(
      guard.canActivate(contextWith(tokenFor(role)).context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('permission matrix', () => {
  const matrix: Record<Role, Record<string, boolean>> = {
    VIEWER: {
      read: true,
      'products:create': false,
      'stock:move': false,
      'suppliers:create': false,
      'purchases:create': false,
      'invoices:create': false,
      'audit:read': false,
      'backup:manage': false,
      'delivery-notes:create': false,
      'delivery-notes:cancel': false,
      'expenses:create': false,
      'expenses:manage': false,
      'finance:read': false,
      'hr:read': false,
      'hr:manage': false,
    },
    MEMBER: {
      read: true,
      'products:create': true,
      'stock:move': true,
      'customers:create': true,
      'orders:create': true,
      'ai:ask': true,
      'products:update': false,
      'customers:update': false,
      'members:add': false,
      'suppliers:create': true,
      'suppliers:update': false,
      'purchases:create': true,
      'purchases:receive': true,
      'purchases:approve': false,
      'purchases:cancel': false,
      'invoices:create': true,
      'invoices:cancel': false,
      'warehouses:manage': false,
      'organization:settings': false,
      'audit:read': false,
      'backup:manage': false,
      'delivery-notes:create': true,
      'delivery-notes:cancel': false,
      'expenses:create': true,
      'expenses:manage': false,
      'finance:read': true,
      // Salaries: MEMBER must not see everyone's pay.
      'hr:read': false,
      'hr:manage': false,
    },
    ADMIN: {
      'products:update': true,
      'products:delete': true,
      'products:import': true,
      'categories:manage': true,
      'customers:update': true,
      'customers:delete': true,
      'orders:cancel': true,
      'members:add': true,
      'members:remove': true,
      'members:role-change': false,
      'organization:update': false,
      'organization:settings': true,
      'warehouses:manage': true,
      'suppliers:update': true,
      'suppliers:delete': true,
      'purchases:approve': true,
      'purchases:cancel': true,
      'invoices:cancel': true,
      'audit:read': true,
      'backup:manage': false,
      'delivery-notes:create': true,
      'delivery-notes:cancel': true,
      'expenses:create': true,
      'expenses:manage': true,
      'finance:read': true,
      'hr:read': true,
      'hr:manage': true,
    },
    OWNER: {
      read: true,
      'products:delete': true,
      'members:role-change': true,
      'organization:update': true,
      'organization:settings': true,
      'warehouses:manage': true,
      'audit:read': true,
      'backup:manage': true,
    },
  };

  it('matches the contract for every role', () => {
    for (const [role, permissions] of Object.entries(matrix)) {
      for (const [permission, allowed] of Object.entries(permissions)) {
        expect(hasPermission(role as Role, permission as Permission)).toBe(allowed);
      }
    }
  });
});
