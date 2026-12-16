/** Backup import phase: employees, attendance, leave, payroll, notifications, audit events (split from backup.service.ts).
 * Runs inside the import transaction, in phase order. */
import { BackupImportContext } from './import-context';
import { Row, optMoney, reqMoney } from './validation-helpers';

export async function importHr(ctx: BackupImportContext): Promise<void> {
  const { tx, auth, data, organizationId, remap, newId, ref, date, dateOrNull, defaultWarehouseId } = ctx;
  if (data.employees.length > 0) {
    await tx.employee.createMany({
      data: data.employees.map((e) => ({
        id: newId(e.id as string),
        organizationId,
        firstName: e.firstName as string,
        lastName: e.lastName as string,
        email: (e.email as string | null) ?? null,
        phone: (e.phone as string | null) ?? null,
        cin: (e.cin as string | null) ?? null,
        position: e.position as string,
        department: (e.department as string | null) ?? null,
        contractType: ((e.contractType as string | undefined) ?? 'CDI') as
          | 'CDI'
          | 'CDD'
          | 'STAGE'
          | 'FREELANCE',
        hireDate: new Date(e.hireDate as string),
        endDate: dateOrNull(e.endDate),
        baseSalary: reqMoney(e, 'baseSalary', 'employees'),
        dependents: (e.dependents as number | undefined) ?? 0,
        archivedAt: dateOrNull(e.archivedAt),
        createdAt: date(e.createdAt),
        updatedAt: date(e.updatedAt),
      })),
    });
  }
  if (data.attendance.length > 0) {
    await tx.attendance.createMany({
      data: data.attendance.map((a) => ({
        id: newId(a.id as string),
        organizationId,
        employeeId: newId(a.employeeId as string),
        date: new Date(a.date as string),
        status: ((a.status as string | undefined) ?? 'PRESENT') as
          | 'PRESENT'
          | 'ABSENT'
          | 'LEAVE'
          | 'SICK',
        note: (a.note as string | null) ?? null,
        createdAt: date(a.createdAt),
        updatedAt: date(a.updatedAt),
      })),
    });
  }
  if (data.leaveRequests.length > 0) {
    await tx.leaveRequest.createMany({
      data: data.leaveRequests.map((l) => ({
        id: newId(l.id as string),
        organizationId,
        employeeId: newId(l.employeeId as string),
        type: ((l.type as string | undefined) ?? 'ANNUAL') as
          | 'ANNUAL'
          | 'SICK'
          | 'UNPAID'
          | 'OTHER',
        startDate: new Date(l.startDate as string),
        endDate: new Date(l.endDate as string),
        status: ((l.status as string | undefined) ?? 'PENDING') as
          | 'PENDING'
          | 'APPROVED'
          | 'REJECTED',
        reason: (l.reason as string | null) ?? null,
        // Original decider ids are not exported; a decided request
        // is attributed to the importer (like purchase orders).
        decidedById:
          l.status && l.status !== 'PENDING' ? auth.userId : null,
        createdAt: date(l.createdAt),
        updatedAt: date(l.updatedAt),
      })),
    });
  }
  if (data.payrollRuns.length > 0) {
    await tx.payrollRun.createMany({
      data: data.payrollRuns.map((r) => ({
        id: newId(r.id as string),
        organizationId,
        periodYear: r.periodYear as number,
        periodMonth: r.periodMonth as number,
        status: ((r.status as string | undefined) ?? 'DRAFT') as
          | 'DRAFT'
          | 'FINALIZED',
        totalGross: optMoney(r, 'totalGross', 'payrollRuns'),
        totalNet: optMoney(r, 'totalNet', 'payrollRuns'),
        totalWithheld: optMoney(r, 'totalWithheld', 'payrollRuns'),
        // Original creator ids are not exported; the importer owns
        // the imported history.
        createdById: auth.userId,
        finalizedAt: dateOrNull(r.finalizedAt),
        createdAt: date(r.createdAt),
        updatedAt: date(r.updatedAt),
      })),
    });
  }
  if (data.payslips.length > 0) {
    await tx.payslip.createMany({
      data: data.payslips.map((slip) => ({
        id: newId(slip.id as string),
        payrollRunId: newId(slip.payrollRunId as string),
        employeeId: newId(slip.employeeId as string),
        employeeName: slip.employeeName as string,
        position: slip.position as string,
        baseSalary: reqMoney(slip, 'baseSalary', 'payslips'),
        workedDays: slip.workedDays as number,
        absentDays: slip.absentDays as number,
        gross: reqMoney(slip, 'gross', 'payslips'),
        cnss: reqMoney(slip, 'cnss', 'payslips'),
        amo: reqMoney(slip, 'amo', 'payslips'),
        ir: reqMoney(slip, 'ir', 'payslips'),
        net: reqMoney(slip, 'net', 'payslips'),
        breakdown: slip.breakdown as never,
        createdAt: date(slip.createdAt),
      })),
    });
  }
  // Employee documents are exported as metadata only (no blob),
  // so import intentionally recreates NO document rows: a row
  // without its file would be a broken download. The skipped
  // metadata count is reported in the import result counts
  // (employeeDocumentsSkipped) so the loss is visible, and the
  // files must be re-uploaded in the new organization.
  if (data.notifications.length > 0) {
    await tx.notification.createMany({
      data: data.notifications.map((n) => ({
        id: newId(n.id as string),
        organizationId,
        type: n.type as string,
        severity: n.severity as string,
        entityType: (n.entityType as string | null) ?? null,
        entityId:
          typeof n.entityId === 'string' && remap.has(n.entityId)
            ? remap.get(n.entityId)
            : null,
        // Alert dedupe keys/params embed entity ids; remap them so
        // evaluation reconciles instead of duplicating alerts.
        dedupeKey: (() => {
          const key = n.dedupeKey as string;
          const sep = key.lastIndexOf(':');
          const suffix = sep >= 0 ? key.slice(sep + 1) : '';
          return remap.has(suffix)
            ? `${key.slice(0, sep + 1)}${remap.get(suffix)}`
            : key;
        })(),
        params: (() => {
          const params = { ...(n.params as Row) };
          for (const field of [
            'productId',
            'invoiceId',
            'lotId',
            'customerId',
            'employeeId',
            'payrollRunId',
            'promoCodeId',
          ]) {
            const value = params[field];
            if (typeof value === 'string' && remap.has(value)) {
              params[field] = remap.get(value);
            }
          }
          return params;
        })() as never,
        readAt: dateOrNull(n.readAt),
        resolvedAt: dateOrNull(n.resolvedAt),
        createdAt: date(n.createdAt),
        updatedAt: date(n.updatedAt),
      })),
    });
  }
  if (data.auditEvents.length > 0) {
    await tx.auditEvent.createMany({
      data: data.auditEvents.map((e) => ({
        id: newId(e.id as string),
        organizationId,
        actorId: null,
        actorName: (e.actorName as string | null) ?? null,
        action: e.action as string,
        entity: e.entity as string,
        entityId:
          typeof e.entityId === 'string' && remap.has(e.entityId)
            ? remap.get(e.entityId)
            : null,
        metadata: (e.metadata as never) ?? null,
        createdAt: date(e.createdAt),
      })),
    });
  }
}
