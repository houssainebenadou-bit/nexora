/** Backup import orchestration: validation, slug handling, the
 * scoped transaction and audit; row recreation lives in the
 * import-* phase modules (split from backup.service.ts). */
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext, slugify } from '../common/common';
import { BackupImportContext } from './import-context';
import { validateBackup } from './validate';
import { randomBytes, randomUUID } from 'crypto';
import { importCatalog } from './import-catalog';
import { importFinance } from './import-finance';
import { importHr } from './import-hr';
import { importSales } from './import-sales';

export async function importBackup(
  prisma: PrismaService,
  audit: AuditService,
  auth: AuthContext,
  backup: unknown,
) {
  const { organization, data } = validateBackup(backup);

  // Slug clash: the imported copy is named "<name> (imported)".
  // The slug lookups below are deliberately unscoped: Organization
  // slugs are globally unique, so checking only the caller's org
  // would miss clashes (the unique constraint remains the backstop).
  let name = organization.name;
  let slug = slugify(name);
  if (await prisma.organization.findUnique({ where: { slug } })) {
    name = `${name} (imported)`.slice(0, 120);
    slug = slugify(name);
    if (await prisma.organization.findUnique({ where: { slug } })) {
      slug = `${slug}-${randomBytes(3).toString('hex')}`;
    }
  }

  const remap = new Map<string, string>();
  const newId = (oldId: string) => {
    const existing = remap.get(oldId);
    if (existing) return existing;
    const id = randomUUID();
    remap.set(oldId, id);
    return id;
  };
  const ref = (oldId: unknown) =>
    typeof oldId === 'string' && oldId ? newId(oldId) : null;
  const date = (value: unknown) =>
    value ? new Date(value as string) : undefined;
  const dateOrNull = (value: unknown) =>
    value ? new Date(value as string) : null;

  // Pre-generate the new organization's id so the whole import
  // transaction can run scoped to it: Organization/Membership and
  // every tenant insert then pass the RLS WITH CHECK for the NEW
  // org (scoping to the caller's org would reject them all).
  // Validation above already ran, so an invalid payload never
  // opens this transaction.
  const newOrganizationId = randomUUID();
  const result = await prisma.withOrganization(
    newOrganizationId,
    async (tx) => {
      const org = await tx.organization.create({
        data: { id: newOrganizationId, ...organization, name, slug },
      });
      const organizationId = org.id;
      await tx.membership.create({
        data: { userId: auth.userId, organizationId, role: 'OWNER' },
      });

      const ctx: BackupImportContext = {
        tx,
        auth,
        data,
        organizationId,
        remap,
        newId,
        ref,
        date,
        dateOrNull,
        defaultWarehouseId: '',
      };
      await importCatalog(ctx);
      await importSales(ctx);
      await importFinance(ctx);
      await importHr(ctx);

      return { organizationId };
    },
    { timeout: 55_000 },
  );


  const counts = {
    categories: data.categories.length,
    warehouses: data.warehouses.length,
    products: data.products.length,
    stockLevels: data.stockLevels.length,
    movements: data.movements.length,
    customers: data.customers.length,
    orders: data.orders.length,
    suppliers: data.suppliers.length,
    purchaseOrders: data.purchaseOrders.length,
    invoices: data.invoices.length,
    deliveryNotes: data.deliveryNotes.length,
    customerReturns: data.customerReturns.length,
    lots: data.lots.length,
    expenses: data.expenses.length,
    purchaseReceipts: data.purchaseReceipts.length,
    promoCodes: data.promoCodes.length,
    employees: data.employees.length,
    attendance: data.attendance.length,
    leaveRequests: data.leaveRequests.length,
    payrollRuns: data.payrollRuns.length,
    payslips: data.payslips.length,
    // Metadata-only in the backup: never recreated (see above).
    employeeDocuments: 0,
    employeeDocumentsSkipped: data.employeeDocuments.length,
    notifications: data.notifications.length,
    auditEvents: data.auditEvents.length,
  };
  // Audit AFTER commit, without the import tx: each recordFor
  // self-scopes to its own org (new org, then caller's org) —
  // passing the new-org tx for the caller-org row would violate
  // the RLS GUC.
  await audit.recordFor(
    auth,
    result.organizationId,
    'backup.import',
    'organization',
    result.organizationId,
    { counts },
  );
  await audit.recordFor(auth, auth.organizationId, 'backup.import', 'organization', result.organizationId, {
    counts,
  });
  return { organizationId: result.organizationId, counts };
}
