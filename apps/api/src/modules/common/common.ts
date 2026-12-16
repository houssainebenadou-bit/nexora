import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
export const ROLES: Role[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'];

/**
 * Server-side permission matrix. Every non-public endpoint declares the
 * permission it needs with @RequirePermission(...); AuthGuard enforces
 * it against the role loaded from the Membership row (never the token
 * claim alone).
 */
export type Permission =
  | 'read'
  | 'products:create'
  | 'products:update'
  | 'products:delete'
  | 'products:import'
  | 'stock:move'
  | 'categories:manage'
  | 'customers:create'
  | 'customers:notes'
  | 'customers:update'
  | 'customers:delete'
  | 'orders:create'
  | 'orders:cancel'
  | 'ai:ask'
  | 'members:add'
  | 'members:remove'
  | 'members:role-change'
  | 'organization:update'
  | 'organization:settings'
  | 'warehouses:manage'
  | 'suppliers:create'
  | 'suppliers:update'
  | 'suppliers:delete'
  | 'purchases:create'
  | 'purchases:approve'
  | 'purchases:receive'
  | 'purchases:cancel'
  | 'invoices:create'
  | 'invoices:cancel'
  | 'delivery-notes:create'
  | 'delivery-notes:cancel'
  | 'returns:create'
  | 'returns:cancel'
  | 'expenses:create'
  | 'expenses:manage'
  | 'audit:read'
  | 'finance:read'
  | 'backup:manage'
  | 'hr:read'
  | 'hr:manage'
  | 'promos:read'
  | 'promos:manage';

const MEMBER_PERMISSIONS: Permission[] = [
  'read',
  'products:create',
  'stock:move',
  'customers:create',
  // Notes are operational (MEMBER+), unlike profile edits (ADMIN+).
  'customers:notes',
  'orders:create',
  'ai:ask',
  'suppliers:create',
  'purchases:create',
  'purchases:receive',
  'invoices:create',
  'delivery-notes:create',
  'returns:create',
  'expenses:create',
  // Cost prices / margins / treasury profit figures: MEMBER+ only.
  // VIEWER responses have those fields redacted (null) instead.
  'finance:read',
  // Promo codes are pricing secrets: MEMBER+ only.
  'promos:read',
];

const ADMIN_PERMISSIONS: Permission[] = [
  ...MEMBER_PERMISSIONS,
  'products:update',
  'products:delete',
  'products:import',
  'categories:manage',
  'customers:update',
  'customers:delete',
  'orders:cancel',
  'members:add',
  'members:remove',
  'organization:settings',
  'warehouses:manage',
  'suppliers:update',
  'suppliers:delete',
  'purchases:approve',
  'purchases:cancel',
  'invoices:cancel',
  'delivery-notes:cancel',
  'returns:cancel',
  'expenses:manage',
  'audit:read',
  // Salary/HR data (employees, payroll, payslips): ADMIN/OWNER only.
  // MEMBER must not see everyone's salaries.
  'hr:read',
  'hr:manage',
  'promos:manage',
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  VIEWER: ['read'],
  MEMBER: MEMBER_PERMISSIONS,
  ADMIN: ADMIN_PERMISSIONS,
  OWNER: [
    ...ADMIN_PERMISSIONS,
    'members:role-change',
    'organization:update',
    'backup:manage',
  ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[role] ?? []).includes(permission);
}

/**
 * True when the role may see cost prices and margin/profit figures
 * (MEMBER+). VIEWER-facing serializers redact those fields to null;
 * margin/treasury endpoints require the 'finance:read' permission.
 * An undefined role (internal callers that predate role threading,
 * e.g. AI summary building for an already-authorised MEMBER+) is
 * treated as allowed so those paths keep their figures.
 */
export function canSeeFinance(role: Role | undefined): boolean {
  return role === undefined || hasPermission(role, 'finance:read');
}

/**
 * Customer snapshot as a VIEWER may see it: display name only.
 * Contact fields (email/phone/address) and any pricing fields in the
 * frozen snapshot are sensitive customer data. MEMBER+ (or internal
 * callers with no role) get the snapshot unchanged.
 */
export function customerSnapshotForRole(
  snapshot: unknown,
  role: Role | undefined,
  fallbackName?: unknown,
): unknown {
  if (canSeeFinance(role)) return snapshot;
  const name =
    (snapshot as { name?: unknown } | null)?.name ?? fallbackName ?? null;
  return { name };
}

/** Authenticated tenant context, attached to the request by AuthGuard. */
export interface AuthContext {
  userId: string;
  organizationId: string;
  role: Role;
}

export const IS_PUBLIC_KEY = 'nexora:isPublic';
export const PERMISSIONS_KEY = 'nexora:permissions';

/** Endpoint reachable without an access token (health, auth entry points). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Permission required for this endpoint (checked by AuthGuard). */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSIONS_KEY, [permission]);

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const request = ctx.switchToHttp().getRequest();
    return request.auth as AuthContext;
  },
);

/**
 * Shared list pagination query (?limit=&offset=). List endpoints
 * keep returning a plain JSON array (web client compatibility) and
 * signal paging via X-Total-Count / X-Has-More / X-Limit / X-Offset
 * response headers (setPaginationHeaders).
 */
export class PaginationQuery {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  offset?: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

/** Clamp limit/offset to sane bounds (default page = legacy 200). */
export function normalizePagination(
  limit?: number,
  offset?: number,
): { limit: number; offset: number } {
  const safeLimit =
    typeof limit === 'number' && Number.isFinite(limit)
      ? Math.min(500, Math.max(1, Math.floor(limit)))
      : 200;
  const safeOffset =
    typeof offset === 'number' && Number.isFinite(offset)
      ? Math.min(1_000_000, Math.max(0, Math.floor(offset)))
      : 0;
  return { limit: safeLimit, offset: safeOffset };
}

export function toPage<T>(
  items: T[],
  total: number,
  limit: number,
  offset: number,
): Page<T> {
  return { items, total, hasMore: offset + items.length < total, limit, offset };
}

/** Mirror a Page into response headers; body stays a plain array. */
export function setPaginationHeaders(
  res: { setHeader: (name: string, value: string) => void },
  page: Page<unknown>,
): void {
  res.setHeader('X-Total-Count', String(page.total));
  res.setHeader('X-Has-More', page.hasMore ? 'true' : 'false');
  res.setHeader('X-Limit', String(page.limit));
  res.setHeader('X-Offset', String(page.offset));
}

/** Trim surrounding whitespace before validation/storage (DTO helper). */
export const trim = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** Trim + lowercase (emails are stored and compared lowercased). */
export const trimLower = () =>
  Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

/**
 * True when `error` is a Prisma unique-constraint violation (P2002).
 * Checked structurally so modules do not need generated Prisma types.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Money is Decimal(12,2) in the database. API responses serialise money
 * fields (unitPrice, total, lineTotal) as strings with 2 decimals —
 * the same JSON shape Prisma's Decimal produced before — so no float
 * rounding ever reaches the client. Dashboard/customer aggregates are
 * plain numbers rounded to 2 decimals (chart-friendly).
 */
export function moneyString(value: unknown): string {
  if (typeof value === 'number') return value.toFixed(2);
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(2) : value;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    'toFixed' in value &&
    typeof (value as { toFixed: unknown }).toFixed === 'function'
  ) {
    return (value as { toFixed: (dp: number) => string }).toFixed(2);
  }
  return String(value);
}

export function moneyNumber(value: unknown): number {
  const n = Number(moneyString(value));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Round to cents using integer arithmetic (avoids float drift). */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** URL-safe slug from an organization name (accents stripped). */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'organization';
}
