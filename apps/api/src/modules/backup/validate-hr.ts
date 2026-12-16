/** Backup validation phase: employees, attendance, leave, payroll, documents, notifications, audit (split from backup.service.ts). */
import { BackupValidationContext, assertRef, fail, isRow, optDate, optInt, optMoney, optString, reqDate, reqEnum, reqInt, reqMoney, reqString } from './validation-helpers';

export function validateHr(ctx: BackupValidationContext): void {
  const { data, categoryIds, warehouseIds, productIds, customerIds, orderIds, supplierIds, purchaseOrderIds, invoiceIds, promoCodeIds, employeeIds, payrollRunIds } = ctx;
data.employees.forEach((row, i) => {
  const ctx = `employees[${i}]`;
  reqString(row, 'firstName', ctx, 80);
  reqString(row, 'lastName', ctx, 80);
  optString(row, 'email', ctx, 254);
  optString(row, 'phone', ctx, 32);
  optString(row, 'cin', ctx, 32);
  reqString(row, 'position', ctx, 120);
  optString(row, 'department', ctx, 120);
  reqEnum(row, 'contractType', ctx, ['CDI', 'CDD', 'STAGE', 'FREELANCE'] as const, 'CDI');
  const hireDate = reqDate(row, 'hireDate', ctx);
  const endDate = optDate(row, 'endDate', ctx);
  if (endDate && endDate < hireDate) fail(`${ctx}.endDate is before hireDate`);
  reqMoney(row, 'baseSalary', ctx);
  optInt(row, 'dependents', ctx, 0, 20, 0);
  optDate(row, 'archivedAt', ctx);
  optDate(row, 'createdAt', ctx);
});

data.attendance.forEach((row, i) => {
  const ctx = `attendance[${i}]`;
  assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
  reqDate(row, 'date', ctx);
  reqEnum(row, 'status', ctx, ['PRESENT', 'ABSENT', 'LEAVE', 'SICK'] as const, 'PRESENT');
  optString(row, 'note', ctx, 500);
  optDate(row, 'createdAt', ctx);
});

data.leaveRequests.forEach((row, i) => {
  const ctx = `leaveRequests[${i}]`;
  assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
  reqEnum(row, 'type', ctx, ['ANNUAL', 'SICK', 'UNPAID', 'OTHER'] as const, 'ANNUAL');
  const startDate = reqDate(row, 'startDate', ctx);
  const endDate = reqDate(row, 'endDate', ctx);
  if (endDate < startDate) fail(`${ctx}.endDate is before startDate`);
  reqEnum(row, 'status', ctx, ['PENDING', 'APPROVED', 'REJECTED'] as const, 'PENDING');
  optString(row, 'reason', ctx, 500);
  // decidedById is a user id and is never exported/imported.
  optDate(row, 'createdAt', ctx);
});

data.payrollRuns.forEach((row, i) => {
  const ctx = `payrollRuns[${i}]`;
  reqInt(row, 'periodYear', ctx, 2000, 2100);
  reqInt(row, 'periodMonth', ctx, 1, 12);
  reqEnum(row, 'status', ctx, ['DRAFT', 'FINALIZED'] as const, 'DRAFT');
  optMoney(row, 'totalGross', ctx);
  optMoney(row, 'totalNet', ctx);
  optMoney(row, 'totalWithheld', ctx);
  // createdById is a user id and is never exported/imported.
  optDate(row, 'finalizedAt', ctx);
  optDate(row, 'createdAt', ctx);
});

data.payslips.forEach((row, i) => {
  const ctx = `payslips[${i}]`;
  assertRef(payrollRunIds, reqString(row, 'payrollRunId', ctx, 128), ctx, 'payrollRun');
  assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
  reqString(row, 'employeeName', ctx, 160);
  reqString(row, 'position', ctx, 120);
  reqMoney(row, 'baseSalary', ctx);
  reqInt(row, 'workedDays', ctx, 0, 31);
  reqInt(row, 'absentDays', ctx, 0, 31);
  const gross = Number(reqMoney(row, 'gross', ctx));
  const withheld =
    Number(reqMoney(row, 'cnss', ctx)) +
    Number(reqMoney(row, 'amo', ctx)) +
    Number(reqMoney(row, 'ir', ctx));
  const net = Number(reqMoney(row, 'net', ctx));
  if (Math.abs(gross - withheld - net) > 0.01) {
    fail(`${ctx} gross does not equal net + cnss + amo + ir`);
  }
  if (!isRow(row.breakdown)) fail(`${ctx}.breakdown must be an object`);
  optDate(row, 'createdAt', ctx);
});

// Employee documents: METADATA ONLY. The file blob (`data`) and the
// uploader's user id are never part of a backup; a row carrying a
// blob is rejected outright rather than silently imported.
data.employeeDocuments.forEach((row, i) => {
  const ctx = `employeeDocuments[${i}]`;
  if (row.data !== undefined) {
    fail(`${ctx}.data must not be included (document metadata only)`);
  }
  assertRef(employeeIds, reqString(row, 'employeeId', ctx, 128), ctx, 'employee');
  reqString(row, 'name', ctx, 255);
  reqString(row, 'mimeType', ctx, 128);
  reqInt(row, 'sizeBytes', ctx, 0, 100_000_000);
  optDate(row, 'createdAt', ctx);
});

data.notifications.forEach((row, i) => {
  const ctx = `notifications[${i}]`;
  reqString(row, 'type', ctx, 64);
  reqString(row, 'severity', ctx, 32);
  optString(row, 'entityType', ctx, 64);
  optString(row, 'entityId', ctx, 128);
  if (!isRow(row.params)) fail(`${ctx}.params must be an object`);
  optDate(row, 'readAt', ctx);
  optDate(row, 'resolvedAt', ctx);
  optDate(row, 'createdAt', ctx);
});

data.auditEvents.forEach((row, i) => {
  const ctx = `auditEvents[${i}]`;
  reqString(row, 'action', ctx, 64);
  reqString(row, 'entity', ctx, 64);
  optString(row, 'actorName', ctx, 120);
  optString(row, 'entityId', ctx, 128);
  if (
    row.metadata !== undefined &&
    row.metadata !== null &&
    !isRow(row.metadata)
  ) {
    fail(`${ctx}.metadata must be an object or null`);
  }
  optDate(row, 'createdAt', ctx);
});
}
