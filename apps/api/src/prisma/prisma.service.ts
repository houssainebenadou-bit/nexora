import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Neon pooled URLs (host contains "-pooler") need `pgbouncer=true` so
 * Prisma disables prepared statements, and serverless functions should
 * keep a single connection. The Vercel Neon integration injects
 * DATABASE_URL without those parameters, so append them here when the
 * pooled host is detected. Local/docker URLs are left untouched.
 */
function databaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url || !url.includes('-pooler')) return url;
  const params: string[] = [];
  if (!url.includes('pgbouncer=')) params.push('pgbouncer=true');
  if (!url.includes('connection_limit=')) params.push('connection_limit=1');
  if (params.length === 0) return url;
  return url + (url.includes('?') ? '&' : '?') + params.join('&');
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const url = databaseUrl();
    super(url ? { datasources: { db: { url } } } : undefined);
  }

  async onModuleInit() { await this.$connect(); }
  async onModuleDestroy() { await this.$disconnect(); }

  /**
   * Run `fn` inside a transaction scoped to one organization for
   * PostgreSQL Row-Level Security (v0.6.0 item 4, see docs/RLS.md):
   * sets the transaction-local `app.current_org_id` GUC that the
   * `tenant_isolation` policies compare against `organizationId`.
   *
   * `set_config(..., true)` is transaction-local, so it can never leak
   * to another request reusing a pooled connection. The org id is a
   * bound parameter, never string-interpolated.
   *
   * HONEST STATE: this only *enforces* isolation when the app connects
   * as a NON-OWNER role (table owners bypass RLS without FORCE) — see
   * docs/RLS.md. Until then it is defence-in-depth plumbing and the
   * application-level `organizationId` filters remain the guarantee.
   * All queries in `fn` MUST use the provided `tx` client; using
   * `this` would run outside the transaction/GUC.
   */
  async withOrganization<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (
      typeof organizationId !== 'string' ||
      organizationId.trim().length === 0 ||
      organizationId.length > 128
    ) {
      throw new Error('withOrganization: organizationId is required');
    }
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
      return fn(tx);
    });
  }
}
