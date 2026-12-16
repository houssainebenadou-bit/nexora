import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import { verifyAccessToken } from './auth.crypto';
import {
  AuthContext,
  hasPermission,
  IS_PUBLIC_KEY,
  Permission,
  PERMISSIONS_KEY,
  Role,
} from '../common/common';

/**
 * Global guard. Every route is authenticated unless marked @Public().
 * The tenant (organizationId) comes ONLY from the access-token claims,
 * and is then verified against the Membership table: the effective
 * role is the one stored in the database, so role changes and member
 * removal take effect immediately, and a token for an organization the
 * user no longer belongs to is rejected.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const header: string | undefined = request.headers?.authorization;
    const token =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length).trim()
        : null;
    const claims = token ? verifyAccessToken(token) : null;
    if (!claims) {
      throw new UnauthorizedException('Authentication required.');
    }

    // Membership is an RLS tenant table: scope the lookup with the
    // claimed org so it stays policy-valid once the runtime role is
    // non-owner and the permissive-unset branch is removed. A forged
    // org claim simply finds no membership row under that GUC.
    const membership = await this.prisma.withOrganization(
      claims.orgId,
      (tx) =>
        tx.membership.findFirst({
          where: { userId: claims.sub, organizationId: claims.orgId },
          select: { role: true },
        }),
    );
    if (!membership) {
      throw new UnauthorizedException('Authentication required.');
    }

    const auth: AuthContext = {
      userId: claims.sub,
      organizationId: claims.orgId,
      role: membership.role as Role,
    };
    request.auth = auth;

    const permissions = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    // Fail closed: a non-public endpoint without a declared permission
    // is a programming error and must not be reachable.
    if (!permissions || permissions.length === 0) {
      throw new ForbiddenException('Insufficient permissions.');
    }
    for (const permission of permissions) {
      if (!hasPermission(auth.role, permission)) {
        throw new ForbiddenException(
          `Your role (${auth.role}) does not allow this action.`,
        );
      }
    }
    return true;
  }
}
