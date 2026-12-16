/**
 * Organization backup/restore (OWNER only, enforced by permission).
 * Export is a whitelist serialisation: no password hashes, refresh
 * tokens, memberships or user emails ever leave. AuthToken,
 * AuthRateLimit and AiRateLimit rows are operational state and are
 * never exported either; employee documents leave as metadata only
 * (never the file blob). Import creates a NEW
 * organization (the importer becomes its OWNER), remaps every id, and
 * preserves totals, stock levels and invoice numbers; invoice
 * counters are rebuilt from the highest imported number per year.
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { exportBackup } from './export';
import { importBackup } from './import';
import { AuthContext } from '../common/common';

export { BACKUP_SCHEMA_VERSION } from './validation-helpers';
export { validateBackup } from './validate';

/**
 * Thin Nest facade over ./backup/* (validation, export and import
 * phases were split out of this file without behaviour change).
 */
@Injectable()
export class BackupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async export(auth: AuthContext, includeAudit = false) {
    return exportBackup(this.prisma, this.audit, auth, includeAudit);
  }

  async import(auth: AuthContext, backup: unknown) {
    return importBackup(this.prisma, this.audit, auth, backup);
  }
}
