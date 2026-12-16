/** Backup export: org-scoped reads + audit; payload shaping in
 * ./export-payload (split from backup.service.ts). */
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthContext } from '../common/common';
import { fail } from './validation-helpers';
import { buildBackupPayload } from './export-payload';

export async function exportBackup(
  prisma: PrismaService,
  audit: AuditService,
  auth: AuthContext,
  includeAudit = false,
) {
  const organizationId = auth.organizationId;
  const where = { organizationId };
  const orderBy = { createdAt: 'asc' as const };
  const [
    organization,
    categories,
    warehouses,
    products,
    stockLevels,
    movements,
    customers,
    orders,
    suppliers,
    purchaseOrders,
    invoices,
    deliveryNotes,
    customerReturns,
    lots,
    expenses,
    purchaseReceipts,
    promoCodes,
    employees,
    attendance,
    leaveRequests,
    payrollRuns,
    payslips,
    employeeDocuments,
    notifications,
    auditEvents,
  ] =
    await prisma.withOrganization(
      organizationId,
      (tx) =>
        Promise.all([
          tx.organization.findUnique({ where: { id: organizationId } }),
          tx.category.findMany({ where, orderBy }),
          tx.warehouse.findMany({ where, orderBy }),
          tx.product.findMany({ where, orderBy }),
          tx.stockLevel.findMany({ where, orderBy }),
          tx.stockMovement.findMany({ where, orderBy }),
          tx.customer.findMany({ where, orderBy }),
          tx.salesOrder.findMany({
            where,
            include: { items: true },
            orderBy,
          }),
          tx.supplier.findMany({ where, orderBy }),
          tx.purchaseOrder.findMany({
            where,
            include: { items: true },
            orderBy,
          }),
          tx.invoice.findMany({ where, orderBy }),
          // Round-3 collections; guarded so partial clients degrade.
          typeof tx.deliveryNote?.findMany === 'function'
            ? tx.deliveryNote.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.customerReturn?.findMany === 'function'
            ? tx.customerReturn.findMany({
                where,
                include: { items: true },
                orderBy,
              })
            : Promise.resolve([]),
          typeof tx.lot?.findMany === 'function'
            ? tx.lot.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.expense?.findMany === 'function'
            ? tx.expense.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.purchaseReceipt?.findMany === 'function'
            ? tx.purchaseReceipt.findMany({ where, orderBy })
            : Promise.resolve([]),
          // v0.6 collections; guarded so partial clients degrade.
          typeof tx.promoCode?.findMany === 'function'
            ? tx.promoCode.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.employee?.findMany === 'function'
            ? tx.employee.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.attendance?.findMany === 'function'
            ? tx.attendance.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.leaveRequest?.findMany === 'function'
            ? tx.leaveRequest.findMany({ where, orderBy })
            : Promise.resolve([]),
          typeof tx.payrollRun?.findMany === 'function'
            ? tx.payrollRun.findMany({ where, orderBy })
            : Promise.resolve([]),
          // Payslip has no organizationId; scope through its payroll run.
          typeof tx.payslip?.findMany === 'function'
            ? tx.payslip.findMany({
                where: { payrollRun: { organizationId } },
                orderBy,
              })
            : Promise.resolve([]),
          // Metadata ONLY: the `data` blob (and uploadedById) is never
          // even selected, so it cannot leak into the JSON backup.
          typeof tx.employeeDocument?.findMany === 'function'
            ? tx.employeeDocument.findMany({
                where,
                orderBy,
                select: {
                  id: true,
                  employeeId: true,
                  name: true,
                  mimeType: true,
                  sizeBytes: true,
                  createdAt: true,
                },
              })
            : Promise.resolve([]),
          tx.notification.findMany({ where, orderBy }),
          includeAudit
            ? tx.auditEvent.findMany({ where, orderBy })
            : Promise.resolve([]),
        ]),
      { timeout: 55_000 },
    );
  if (!organization) fail('organization not found');

  const backup = buildBackupPayload(
    {
      organization,
      categories,
      warehouses,
      products,
      stockLevels,
      movements,
      customers,
      orders,
      suppliers,
      purchaseOrders,
      invoices,
      deliveryNotes,
      customerReturns,
      lots,
      expenses,
      purchaseReceipts,
      promoCodes,
      employees,
      attendance,
      leaveRequests,
      payrollRuns,
      payslips,
      employeeDocuments,
      notifications,
      auditEvents,
    },
    includeAudit,
  );

  // After the scoped reads committed: recordFor self-scopes.
  await audit.recordFor(auth, organizationId, 'backup.export', 'organization', organizationId, {
    includeAudit,
  });
  return backup;
}
