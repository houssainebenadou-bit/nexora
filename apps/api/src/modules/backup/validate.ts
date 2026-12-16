/** Whole-backup validation: envelope, row caps, id sets and
 * uniqueness here; per-collection field checks in validate-*.
 * (split from backup.service.ts) */
import { BACKUP_SCHEMA_VERSION, BackupValidationContext, COLLECTIONS, MAX_TOTAL_ROWS, Row, fail, idSet, isRow, optString, reqDate, reqInt, reqString, rowsOf } from './validation-helpers';
import { validateCatalog } from './validate-catalog';
import { validateHr } from './validate-hr';
import { validateOperations } from './validate-operations';
import { validateSales } from './validate-sales';

export function validateBackup(backup: unknown) {
  if (!isRow(backup)) fail('backup must be an object');
  if (backup.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    fail(`schemaVersion must be ${BACKUP_SCHEMA_VERSION}`);
  }
  if (!isRow(backup.organization)) fail('organization is required');
  const org = backup.organization;
  const organization = {
    name: reqString(org, 'name', 'organization', 120),
    legalName: optString(org, 'legalName', 'organization', 160),
    ice: optString(org, 'ice', 'organization', 15),
    taxId: optString(org, 'taxId', 'organization', 32),
    rc: optString(org, 'rc', 'organization', 64),
    address: optString(org, 'address', 'organization', 255),
    phone: optString(org, 'phone', 'organization', 32),
  };
  if (organization.ice && !/^\d{15}$/.test(organization.ice)) {
    fail('organization.ice must be exactly 15 digits');
  }

  const data = Object.fromEntries(
    COLLECTIONS.map((name) => [name, rowsOf(backup, name)]),
  ) as Record<(typeof COLLECTIONS)[number], Row[]>;

  // Row cap includes nested order/purchase items.
  let totalRows = 0;
  for (const name of COLLECTIONS) {
    totalRows += data[name].length;
    for (const row of data[name]) {
      if (Array.isArray(row.items)) totalRows += row.items.length;
    }
  }
  if (totalRows > MAX_TOTAL_ROWS) {
    fail(`too many rows (${totalRows}, max ${MAX_TOTAL_ROWS})`);
  }

  const categoryIds = idSet(data.categories, 'categories');
  const warehouseIds = idSet(data.warehouses, 'warehouses');
  const productIds = idSet(data.products, 'products');
  idSet(data.stockLevels, 'stockLevels');
  idSet(data.movements, 'movements');
  const customerIds = idSet(data.customers, 'customers');
  const orderIds = idSet(data.orders, 'orders');
  const supplierIds = idSet(data.suppliers, 'suppliers');
  const purchaseOrderIds = idSet(data.purchaseOrders, 'purchaseOrders');
  const invoiceIds = idSet(data.invoices, 'invoices');
  idSet(data.deliveryNotes, 'deliveryNotes');
  idSet(data.customerReturns, 'customerReturns');
  idSet(data.lots, 'lots');
  idSet(data.expenses, 'expenses');
  idSet(data.purchaseReceipts, 'purchaseReceipts');
  const promoCodeIds = idSet(data.promoCodes, 'promoCodes');
  const employeeIds = idSet(data.employees, 'employees');
  idSet(data.attendance, 'attendance');
  idSet(data.leaveRequests, 'leaveRequests');
  const payrollRunIds = idSet(data.payrollRuns, 'payrollRuns');
  idSet(data.payslips, 'payslips');
  idSet(data.employeeDocuments, 'employeeDocuments');
  idSet(data.notifications, 'notifications');
  idSet(data.auditEvents, 'auditEvents');

  const unique = (values: string[], ctx: string) => {
    const seen = new Set<string>();
    for (const value of values) {
      const key = value.toLowerCase();
      if (seen.has(key)) fail(`${ctx} contains duplicate "${value}"`);
      seen.add(key);
    }
  };
  unique(
    data.categories.map((r, i) => reqString(r, 'name', `categories[${i}]`, 80)),
    'categories.name',
  );
  unique(
    data.warehouses.map((r, i) => reqString(r, 'name', `warehouses[${i}]`, 80)),
    'warehouses.name',
  );
  unique(
    data.products.map((r, i) => reqString(r, 'sku', `products[${i}]`, 64)),
    'products.sku',
  );
  unique(
    data.orders.map((r, i) =>
      reqString(r, 'idempotencyKey', `orders[${i}]`, 128),
    ),
    'orders.idempotencyKey',
  );
  unique(
    data.invoices.map((r, i) => reqString(r, 'number', `invoices[${i}]`, 40)),
    'invoices.number',
  );
  unique(
    data.notifications.map((r, i) =>
      reqString(r, 'dedupeKey', `notifications[${i}]`, 200),
    ),
    'notifications.dedupeKey',
  );
  unique(
    data.deliveryNotes.map((r, i) =>
      reqString(r, 'number', `deliveryNotes[${i}]`, 40),
    ),
    'deliveryNotes.number',
  );
  unique(
    data.deliveryNotes.map((r, i) =>
      reqString(r, 'orderId', `deliveryNotes[${i}]`, 128),
    ),
    'deliveryNotes.orderId',
  );
  unique(
    data.customerReturns.map((r, i) =>
      reqString(r, 'number', `customerReturns[${i}]`, 40),
    ),
    'customerReturns.number',
  );
  unique(
    data.promoCodes.map((r, i) => reqString(r, 'code', `promoCodes[${i}]`, 64)),
    'promoCodes.code',
  );
  unique(
    data.attendance.map(
      (r, i) =>
        `${reqString(r, 'employeeId', `attendance[${i}]`, 128)}@${reqDate(r, 'date', `attendance[${i}]`).toISOString()}`,
    ),
    'attendance.employeeId+date',
  );
  unique(
    data.payrollRuns.map(
      (r, i) =>
        `${reqInt(r, 'periodYear', `payrollRuns[${i}]`, 2000, 2100)}-${reqInt(r, 'periodMonth', `payrollRuns[${i}]`, 1, 12)}`,
    ),
    'payrollRuns.period',
  );
  unique(
    data.payslips.map(
      (r, i) =>
        `${reqString(r, 'payrollRunId', `payslips[${i}]`, 128)}@${reqString(r, 'employeeId', `payslips[${i}]`, 128)}`,
    ),
    'payslips.payrollRunId+employeeId',
  );
  const ctx: BackupValidationContext = {
    data,
    categoryIds,
    warehouseIds,
    productIds,
    customerIds,
    orderIds,
    supplierIds,
    purchaseOrderIds,
    invoiceIds,
    promoCodeIds,
    employeeIds,
    payrollRunIds,
  };
  validateCatalog(ctx);
  validateSales(ctx);
  validateOperations(ctx);
  validateHr(ctx);

  return { organization, data, totalRows };
}
