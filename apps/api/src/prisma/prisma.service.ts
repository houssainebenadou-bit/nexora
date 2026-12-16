import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/** Transaction client handed to tenant-scoped service code. */
export type TenantTx = Prisma.TransactionClient;

/**
 * Options forwarded to the interactive transaction opened by
 * withOrganization. `isolationLevel` preserves the Serializable
 * transactions some services already relied on; `timeout`/`maxWait`
 * (ms) exist because Prisma's 5s interactive-transaction default is
 * too small for whole-request wraps (backup, imports, AI tools) on a
 * pooled Neon connection.
 */
export interface WithOrganizationOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  maxWait?: number;
  timeout?: number;
}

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
   * docs/RLS.md. Until ops switches the runtime role it is
   * defence-in-depth plumbing and the application-level
   * `organizationId` filters remain the guarantee. As of v0.6.3 every
   * tenant-data service path runs inside this helper (auth/identity
   * paths stay unscoped by design — see docs/RLS.md).
   * All queries in `fn` MUST use the provided `tx` client; using
   * `this` would run outside the transaction/GUC. Never nest
   * withOrganization (or $transaction) inside `fn`: with
   * connection_limit=1 serverless pooling the inner transaction would
   * wait on the connection the outer one holds. Pass `tx` down
   * instead. Where a service previously opened its own $transaction
   * (e.g. Serializable), that transaction IS this one — the GUC is
   * set inside it, there is no double wrap.
   */
  async withOrganization<T>(
    organizationId: string,
    fn: (tx: TenantTx) => Promise<T>,
    options: WithOrganizationOptions = {},
  ): Promise<T> {
    if (
      typeof organizationId !== 'string' ||
      organizationId.trim().length === 0 ||
      organizationId.length > 128
    ) {
      throw new Error('withOrganization: organizationId is required');
    }
    return this.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
        return fn(tx);
      },
      {
        // Whole-request wraps do more work than Prisma's 5s default
        // allows on a cold pooled connection; 15s is the floor,
        // long paths (backup/import/AI) pass a larger timeout.
        maxWait: options.maxWait ?? 10_000,
        timeout: options.timeout ?? 15_000,
        ...(options.isolationLevel
          ? { isolationLevel: options.isolationLevel }
          : {}),
      },
    );
  }
}
