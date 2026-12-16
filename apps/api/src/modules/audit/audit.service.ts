import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface AuditEntry {
  orgId: string;
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface AuditFilters {
  action?: string;
  entity?: string;
  actorId?: string;
  page?: number;
  pageSize?: number;
}

const SENSITIVE_KEY = /password|token|secret|hash|cookie|authorization|api[-_]?key/i;

/** Drop anything that must never land in an audit trail, recursively. */
export function sanitizeAuditMetadata(
  value: unknown,
  depth = 0,
): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitizeAuditMetadata(v, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) continue;
    out[key] = sanitizeAuditMetadata(v, depth + 1);
  }
  return out;
}

/**
 * Append-only audit trail. record() is best-effort: it never throws, so
 * an audit failure cannot fail the business operation it describes.
 * Callers pass the transaction client when the audit row must commit
 * with the mutation, or the root client after the transaction commits.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(client: unknown, entry: AuditEntry): Promise<void> {
    try {
      const db = (client ?? this.prisma) as {
        auditEvent?: { create: (args: unknown) => Promise<unknown> };
        user?: {
          findUnique: (args: unknown) => Promise<{ fullName: string } | null>;
        };
      };
      if (!db.auditEvent?.create) return;
      let actorName = entry.actorName ?? null;
      if (!actorName && entry.actorId && db.user?.findUnique) {
        try {
          const user = await db.user.findUnique({
            where: { id: entry.actorId },
            select: { fullName: true },
          });
          actorName = user?.fullName ?? null;
        } catch {
          actorName = null;
        }
      }
      await db.auditEvent.create({
        data: {
          organizationId: entry.orgId,
          actorId: entry.actorId ?? null,
          actorName,
          action: entry.action,
          entity: entry.entity,
          entityId: entry.entityId ?? null,
          metadata: entry.metadata
            ? (sanitizeAuditMetadata(entry.metadata) as never)
            : null,
        },
      });
    } catch {
      // Best-effort by design; see class doc.
    }
  }

  /**
   * Record with no caller transaction (auth/identity paths): opens
   * its own org-scoped transaction so the audit insert is never an
   * unscoped tenant write. Best-effort like record().
   */
  async recordScoped(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.withOrganization(entry.orgId, (tx) =>
        this.record(tx, entry),
      );
    } catch {
      // Best-effort by design; see class doc.
    }
  }

  /**
   * Convenience wrapper. Callers already inside
   * PrismaService.withOrganization MUST pass their `tx` as `client`
   * so the audit row commits with the mutation and runs under the
   * same RLS GUC. Without a client (auth/identity paths, or after a
   * transaction has committed) the write opens its own org-scoped
   * transaction so it is never an unscoped tenant write.
   */
  async recordFor(
    auth: { organizationId: string; userId: string } | undefined,
    organizationId: string,
    action: string,
    entity: string,
    entityId?: string | null,
    metadata?: Record<string, unknown> | null,
    client?: unknown,
  ): Promise<void> {
    const entry: AuditEntry = {
      orgId: organizationId,
      actorId: auth?.userId ?? null,
      action,
      entity,
      entityId: entityId ?? null,
      metadata: metadata ?? null,
    };
    if (client) {
      await this.record(client, entry);
      return;
    }
    try {
      await this.prisma.withOrganization(organizationId, (tx) =>
        this.record(tx, entry),
      );
    } catch {
      // Best-effort by design; see class doc. (record() already
      // swallows its own failures; this covers opening the tx.)
    }
  }

  async list(organizationId: string, filters: AuditFilters = {}) {
    const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
    const pageSize = Math.min(
      100,
      Math.max(1, Math.floor(filters.pageSize ?? 50) || 50),
    );
    const where = {
      organizationId,
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.entity ? { entity: filters.entity } : {}),
      ...(filters.actorId ? { actorId: filters.actorId } : {}),
    };
    const { items, total, names } =
      await this.prisma.withOrganization(organizationId, async (tx) => {
        const [items, total] = await Promise.all([
          tx.auditEvent.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          tx.auditEvent.count({ where }),
        ]);
        // Resolve actor names for rows recorded before a name was known.
        const missingIds = [
          ...new Set(
            items
              .filter((i) => !i.actorName && i.actorId)
              .map((i) => i.actorId as string),
          ),
        ];
        const names = new Map<string, string>();
        if (missingIds.length > 0) {
          const users = await tx.user.findMany({
            where: { id: { in: missingIds } },
            select: { id: true, fullName: true },
          });
          for (const user of users) names.set(user.id, user.fullName);
        }
        return { items, total, names };
      });
    return {
      items: items.map((item) => ({
        id: item.id,
        organizationId: item.organizationId,
        actorId: item.actorId,
        actorName:
          item.actorName ??
          (item.actorId ? (names.get(item.actorId) ?? null) : null),
        action: item.action,
        entity: item.entity,
        entityId: item.entityId,
        metadata: item.metadata ?? null,
        createdAt: item.createdAt,
      })),
      total,
      page,
      pageSize,
    };
  }
}
