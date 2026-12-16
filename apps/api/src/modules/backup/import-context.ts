/** Shared state threaded through the import-* phase functions
 * (split from backup.service.ts). */
import { TenantTx } from '../../prisma/prisma.service';
import { AuthContext } from '../common/common';
import { validateBackup } from './validate';

export interface BackupImportContext {
  tx: TenantTx;
  auth: AuthContext;
  data: ReturnType<typeof validateBackup>['data'];
  organizationId: string;
  /** Old id -> new id, filled as rows are recreated. */
  remap: Map<string, string>;
  newId: (oldId: string) => string;
  ref: (oldId: unknown) => string | null;
  date: (value: unknown) => Date | undefined;
  dateOrNull: (value: unknown) => Date | null;
  /** Set by the catalog phase; later phases fall back to it. */
  defaultWarehouseId: string;
}
