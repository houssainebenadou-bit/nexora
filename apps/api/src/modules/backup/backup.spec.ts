import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// backup.service imports the Prisma.DbNull sentinel as a value; mock
// it so the suite stays hermetic without a generated Prisma client.
jest.mock('@prisma/client', () => ({
  Prisma: { DbNull: Symbol('DbNull') },
}));

import { BackupService, validateBackup } from './backup.service';
import { AuthContext } from '../common/common';

const ORG_ID = 'org-1';
const owner: AuthContext = { userId: 'owner-1', organizationId: ORG_ID, role: 'OWNER' };
const fakeAudit = () => ({ recordFor: jest.fn().mockResolvedValue(undefined) });

/** Fake PrismaService.withOrganization: runs fn with the fake itself
 *  as the tx client, so delegate assertions keep working. */
const scoped = <T extends object>(prisma: T) =>
  Object.assign(prisma, {
    withOrganization: jest.fn(
      async (_org: string, fn: (tx: T) => Promise<unknown>) => fn(prisma),
    ),
  });

function sampleBackup() {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-16T00:00:00Z',
    organization: {
      name: 'Alpha',
      legalName: 'Alpha SARL',
      ice: '001234567000089',
      taxId: '12345678',
      rc: 'RC 42',
      address: 'Errachidia',
      phone: null,
    },
    categories: [{ id: 'cat-1', name: 'Électronique' }],
    warehouses: [
      { id: 'wh-1', name: 'Main warehouse', code: null, isDefault: true, archivedAt: null },
      { id: 'wh-2', name: 'Secondary', code: 'WH-2', isDefault: false, archivedAt: null },
    ],
    products: [
      {
        id: 'p1',
        categoryId: 'cat-1',
        name: 'Laptop',
        sku: 'LAP-1',
        unitPrice: '1000.00',
        costPrice: '700.00',
        taxRate: 20,
        stock: 10,
        reorderLevel: 5,
        trackLots: true,
        archivedAt: null,
      },
    ],
    stockLevels: [
      { id: 'sl-1', productId: 'p1', warehouseId: 'wh-1', quantity: 7 },
      { id: 'sl-2', productId: 'p1', warehouseId: 'wh-2', quantity: 3 },
    ],
    movements: [
      { id: 'm1', productId: 'p1', warehouseId: 'wh-1', quantity: 10, reason: 'Initial stock' },
    ],
    customers: [{ id: 'cu1', name: 'Sara', email: 'sara@example.com', discountPercent: '5.00' }],
    orders: [
      {
        id: 'o1',
        customerId: 'cu1',
        customerName: 'Sara',
        warehouseId: 'wh-1',
        status: 'CONFIRMED',
        total: '1000.00',
        discountTotal: '100.00',
        discountLabel: 'BIENVENUE10 (-10%)',
        promoCodeId: 'promo-1',
        idempotencyKey: 'key-1',
        items: [
          {
            id: 'oi1',
            productId: 'p1',
            productName: 'Laptop',
            sku: 'LAP-1',
            unitPrice: '1000.00',
            costPrice: '700.00',
            quantity: 1,
            lineTotal: '1000.00',
            lotAllocations: [
              { lotId: 'lot-1', lotNumber: 'A', expiryDate: '2027-06-01T00:00:00Z', quantity: 1 },
            ],
          },
        ],
      },
    ],
    suppliers: [{ id: 'sup-1', name: 'Atlas', ice: '002345678000091' }],
    purchaseOrders: [
      {
        id: 'po1',
        supplierId: 'sup-1',
        supplierName: 'Atlas',
        status: 'APPROVED',
        total: '7000.00',
        items: [
          {
            id: 'poi1',
            productId: 'p1',
            productName: 'Laptop',
            sku: 'LAP-1',
            quantity: 10,
            receivedQty: 0,
            unitCost: '700.00',
            lineTotal: '7000.00',
          },
        ],
      },
    ],
    invoices: [
      {
        id: 'inv-1',
        orderId: 'o1',
        number: 'FAC-2026-0003',
        issuedAt: '2026-12-01T00:00:00Z',
        dueDate: '2026-12-31T00:00:00Z',
        paidAt: null,
        status: 'ISSUED',
        subtotalHt: '1000.00',
        discountHt: '100.00',
        discountLabel: 'BIENVENUE10 (-10%)',
        totalTva: '200.00',
        totalTtc: '1200.00',
        customerSnapshot: { name: 'Sara' },
        orgSnapshot: { name: 'Alpha' },
        lines: [],
      },
    ],
    deliveryNotes: [
      {
        id: 'dn-1',
        orderId: 'o1',
        number: 'BL-2026-0002',
        status: 'DELIVERED',
        warehouseId: 'wh-1',
        warehouseName: 'Main warehouse',
        customerName: 'Sara',
        recipientName: 'Sara',
        deliveryAddress: 'Errachidia',
        deliveryDate: '2026-12-05T00:00:00Z',
        deliveredAt: '2026-12-05T10:00:00Z',
        receivedBy: 'Sara',
        items: [
          { productId: 'p1', productName: 'Laptop', sku: 'LAP-1', quantity: 1 },
        ],
        customerSnapshot: { name: 'Sara' },
        orgSnapshot: { name: 'Alpha' },
      },
    ],
    lots: [
      { id: 'lot-1', productId: 'p1', warehouseId: 'wh-1', lotNumber: 'A', expiryDate: '2027-06-01T00:00:00Z', quantity: 7 },
      { id: 'lot-2', productId: 'p1', warehouseId: 'wh-2', lotNumber: 'LEGACY', expiryDate: null, quantity: 3 },
    ],
    expenses: [
      {
        id: 'exp-1',
        category: 'RENT',
        label: 'Loyer',
        amount: '8500.00',
        date: '2026-12-03T00:00:00Z',
        paymentMethod: 'BANK',
        supplierId: 'sup-1',
        note: null,
      },
    ],
    purchaseReceipts: [
      {
        id: 'rcpt-1',
        purchaseOrderId: 'po1',
        productId: 'p1',
        warehouseId: 'wh-1',
        quantity: 4,
        unitCost: '700.00',
        total: '2800.00',
      },
    ],
    promoCodes: [
      {
        id: 'promo-1',
        code: 'BIENVENUE10',
        type: 'PERCENT',
        value: '10.00',
        minSubtotalHt: null,
        maxUses: null,
        usedCount: 1,
        validFrom: null,
        validUntil: null,
        active: true,
        customerId: 'cu1',
      },
    ],
    employees: [
      {
        id: 'emp-1',
        firstName: 'Yassine',
        lastName: 'El Amrani',
        email: 'yassine.elamrani@example.com',
        phone: null,
        cin: null,
        position: 'Comptable',
        department: 'Finance',
        contractType: 'CDI',
        hireDate: '2024-03-01T00:00:00Z',
        endDate: null,
        baseSalary: '8500.00',
        dependents: 2,
        archivedAt: null,
      },
    ],
    attendance: [
      { id: 'att-1', employeeId: 'emp-1', date: '2026-12-01T00:00:00Z', status: 'PRESENT', note: null },
    ],
    leaveRequests: [
      {
        id: 'leave-1',
        employeeId: 'emp-1',
        type: 'ANNUAL',
        startDate: '2026-12-24T00:00:00Z',
        endDate: '2026-12-26T00:00:00Z',
        status: 'APPROVED',
        reason: null,
      },
    ],
    payrollRuns: [
      {
        id: 'run-1',
        periodYear: 2026,
        periodMonth: 11,
        status: 'FINALIZED',
        totalGross: '8500.00',
        totalNet: '7000.00',
        totalWithheld: '1500.00',
        finalizedAt: '2026-11-30T00:00:00Z',
      },
    ],
    payslips: [
      {
        id: 'slip-1',
        payrollRunId: 'run-1',
        employeeId: 'emp-1',
        employeeName: 'Yassine El Amrani',
        position: 'Comptable',
        baseSalary: '8500.00',
        workedDays: 22,
        absentDays: 0,
        gross: '8500.00',
        cnss: '400.00',
        amo: '200.00',
        ir: '900.00',
        net: '7000.00',
        breakdown: { cnss: '400.00' },
      },
    ],
    employeeDocuments: [
      {
        id: 'doc-1',
        employeeId: 'emp-1',
        name: 'contrat.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 12345,
      },
    ],
    notifications: [
      {
        id: 'n1',
        type: 'LOW_STOCK',
        severity: 'warning',
        entityType: 'product',
        entityId: 'p1',
        dedupeKey: 'low-stock:p1',
        params: { productId: 'p1', stock: 1 },
        readAt: null,
        resolvedAt: null,
      },
    ],
    auditEvents: [
      {
        id: 'e1',
        actorName: 'Owner',
        action: 'product.create',
        entity: 'product',
        entityId: 'p1',
        metadata: null,
      },
    ],
  };
}

describe('BackupService.export', () => {
  function make() {
    const empty = jest.fn().mockResolvedValue([]);
    const prisma = scoped({
      organization: {
        findUnique: jest.fn().mockResolvedValue({
          id: ORG_ID,
          name: 'Alpha',
          slug: 'alpha',
          legalName: 'Alpha SARL',
          ice: '001234567000089',
          taxId: '12345678',
          rc: 'RC 42',
          address: null,
          phone: null,
        }),
      },
      category: { findMany: empty },
      warehouse: { findMany: empty },
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'p1',
            categoryId: null,
            name: 'Laptop',
            sku: 'LAP-1',
            unitPrice: '1000.00',
            costPrice: '700.00',
            taxRate: 20,
            stock: 10,
            reorderLevel: 5,
            archivedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            // Fields that must never be exported if present on the row.
            passwordHash: 'secret-hash',
          },
        ]),
      },
      stockLevel: { findMany: empty },
      stockMovement: { findMany: empty },
      customer: { findMany: empty },
      salesOrder: { findMany: empty },
      supplier: { findMany: empty },
      purchaseOrder: { findMany: empty },
      invoice: { findMany: empty },
      deliveryNote: { findMany: empty },
      lot: { findMany: empty },
      expense: { findMany: empty },
      purchaseReceipt: { findMany: empty },
      promoCode: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'promo-1', code: 'BIENVENUE10', type: 'PERCENT', value: '10.00',
            minSubtotalHt: null, maxUses: null, usedCount: 1,
            validFrom: null, validUntil: null, active: true, customerId: null,
            createdAt: new Date(), updatedAt: new Date(),
          },
        ]),
      },
      employee: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'emp-1', firstName: 'Yassine', lastName: 'El Amrani',
            email: 'yassine.elamrani@example.com', phone: null, cin: null,
            position: 'Comptable', department: 'Finance', contractType: 'CDI',
            hireDate: new Date(), endDate: null, baseSalary: '8500.00',
            dependents: 2, archivedAt: null,
            createdAt: new Date(), updatedAt: new Date(),
          },
        ]),
      },
      attendance: { findMany: empty },
      leaveRequest: { findMany: empty },
      payrollRun: { findMany: empty },
      payslip: { findMany: empty },
      employeeDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'doc-1', employeeId: 'emp-1', name: 'contrat.pdf',
            mimeType: 'application/pdf', sizeBytes: 12345,
            createdAt: new Date(),
            // Must never be exported even if present on the row.
            data: Buffer.from('blob-secret'),
            uploadedById: 'owner-1',
          },
        ]),
      },
      // Operational auth state: must never even be queried.
      authToken: { findMany: jest.fn().mockResolvedValue([{ tokenHash: 'auth-secret' }]) },
      authRateLimit: { findMany: jest.fn().mockResolvedValue([]) },
      aiRateLimit: { findMany: jest.fn().mockResolvedValue([]) },
      notification: { findMany: empty },
      auditEvent: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'e1',
            actorId: 'owner-1',
            actorName: 'Owner',
            action: 'product.create',
            entity: 'product',
            entityId: 'p1',
            metadata: null,
            createdAt: new Date(),
          },
        ]),
      },
    });
    return {
      service: new BackupService(prisma as never, fakeAudit() as never),
      prisma,
    };
  }

  it('exports a whitelisted shape with no secrets, memberships or user emails', async () => {
    const { service, prisma } = make();
    const backup = await service.export(owner, true);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
      { timeout: 55_000 },
    );
    const serialized = JSON.stringify(backup);
    expect(backup.schemaVersion).toBe(1);
    expect(backup.organization).toMatchObject({ name: 'Alpha', ice: '001234567000089' });
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('secret-hash');
    expect(serialized).not.toContain('refreshToken');
    // Operational rate-limit state is never exported.
    expect(serialized).not.toContain('aiRateLimit');
    expect(backup).not.toHaveProperty('aiRateLimits');
    expect(serialized).not.toContain('membership');
    expect(serialized).not.toContain('owner-1'); // actorId stripped
    expect(backup.products[0]).toMatchObject({
      unitPrice: '1000.00',
      costPrice: '700.00',
      taxRate: 20,
    });
    expect(backup.auditEvents).toHaveLength(1);
    // Round-3 collections are always present (empty here).
    expect(backup.deliveryNotes).toEqual([]);
    expect(backup.lots).toEqual([]);
    expect(backup.expenses).toEqual([]);
    expect(backup.purchaseReceipts).toEqual([]);
    expect(backup.products[0]).toMatchObject({ trackLots: false });
    // v0.6 collections exported; document is metadata only.
    expect(backup.promoCodes[0]).toMatchObject({ code: 'BIENVENUE10', value: '10.00' });
    expect(backup.employees[0]).toMatchObject({ baseSalary: '8500.00', dependents: 2 });
    expect(backup.attendance).toEqual([]);
    expect(backup.leaveRequests).toEqual([]);
    expect(backup.payrollRuns).toEqual([]);
    expect(backup.payslips).toEqual([]);
    expect(backup.employeeDocuments[0]).toEqual({
      id: 'doc-1',
      employeeId: 'emp-1',
      name: 'contrat.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 12345,
      createdAt: expect.any(Date),
    });
    expect(serialized).not.toContain('blob-secret');
    expect(serialized).not.toContain('uploadedById');
    expect(serialized).not.toContain('auth-secret');
    expect(backup).not.toHaveProperty('authTokens');
    expect(backup).not.toHaveProperty('authRateLimits');
  });

  it('never queries auth/rate-limit tables on export', async () => {
    const { service, prisma } = make();
    await service.export(owner, true);
    expect(prisma.authToken.findMany).not.toHaveBeenCalled();
    expect(prisma.authRateLimit.findMany).not.toHaveBeenCalled();
    expect(prisma.aiRateLimit.findMany).not.toHaveBeenCalled();
    // Document blob is not even selected.
    const select = prisma.employeeDocument.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('data');
    expect(select).not.toHaveProperty('uploadedById');
  });

  it('omits auditEvents unless includeAudit is set', async () => {
    const { service, prisma } = make();
    const backup = await service.export(owner, false);
    expect('auditEvents' in backup).toBe(false);
    expect(prisma.auditEvent.findMany).not.toHaveBeenCalled();
  });
});

describe('BackupService.import', () => {
  function make(slugTaken = false) {
    const created: Record<string, unknown[]> = {};
    const delegate = (name: string) => ({
      createMany: jest.fn(async ({ data }: never) => {
        created[name] = data as unknown[];
        return { count: (data as unknown[]).length };
      }),
      create: jest.fn(async ({ data }: never) => ({
        id: `new-${name}`,
        ...(data as object),
      })),
    });
    const tx = {
      organization: delegate('organization'),
      membership: delegate('membership'),
      warehouse: delegate('warehouse'),
      category: delegate('category'),
      product: delegate('product'),
      stockLevel: delegate('stockLevel'),
      stockMovement: delegate('stockMovement'),
      customer: delegate('customer'),
      supplier: delegate('supplier'),
      salesOrder: delegate('salesOrder'),
      salesOrderItem: delegate('salesOrderItem'),
      purchaseOrder: delegate('purchaseOrder'),
      purchaseOrderItem: delegate('purchaseOrderItem'),
      invoice: delegate('invoice'),
      invoiceCounter: delegate('invoiceCounter'),
      deliveryNote: delegate('deliveryNote'),
      deliveryNoteCounter: delegate('deliveryNoteCounter'),
      lot: delegate('lot'),
      expense: delegate('expense'),
      purchaseReceipt: delegate('purchaseReceipt'),
      promoCode: delegate('promoCode'),
      employee: delegate('employee'),
      attendance: delegate('attendance'),
      leaveRequest: delegate('leaveRequest'),
      payrollRun: delegate('payrollRun'),
      payslip: delegate('payslip'),
      employeeDocument: delegate('employeeDocument'),
      customerReturn: delegate('customerReturn'),
      customerReturnItem: delegate('customerReturnItem'),
      customerReturnCounter: delegate('customerReturnCounter'),
      notification: delegate('notification'),
      auditEvent: delegate('auditEvent'),
    };
    // Organization create must return an id.
    tx.organization.create = jest.fn(async ({ data }: never) => ({
      id: 'org-imported',
      ...(data as object),
    }));
    const prisma = {
      organization: {
        findUnique: jest
          .fn()
          .mockResolvedValue(slugTaken ? { id: 'org-existing' } : null),
      },
      withOrganization: jest.fn(
        async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx),
      ),
    };
    return {
      service: new BackupService(prisma as never, fakeAudit() as never),
      prisma,
      tx,
      created,
    };
  }

  it('creates a new organization, remaps ids and rebuilds invoice counters', async () => {
    const { service, prisma, tx, created } = make();
    const result = await service.import(owner, sampleBackup());
    // The new org id is pre-generated so the import transaction can
    // be scoped to it (RLS WITH CHECK); it is not the caller's org.
    const newOrgId = result.organizationId;
    expect(newOrgId).toBeTruthy();
    expect(newOrgId).not.toBe(ORG_ID);
    expect(prisma.withOrganization).toHaveBeenCalledWith(
      newOrgId,
      expect.any(Function),
      { timeout: 55_000 },
    );
    expect(tx.organization.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: newOrgId }),
    });
    expect(result.counts).toMatchObject({
      products: 1,
      warehouses: 2,
      orders: 1,
      invoices: 1,
      deliveryNotes: 1,
      lots: 2,
      expenses: 1,
      purchaseReceipts: 1,
      promoCodes: 1,
      employees: 1,
      attendance: 1,
      leaveRequests: 1,
      payrollRuns: 1,
      payslips: 1,
      employeeDocuments: 0,
      employeeDocumentsSkipped: 1,
      notifications: 1,
    });
    // Importer becomes OWNER of the new organization.
    expect(tx.membership.create).toHaveBeenCalledWith({
      data: { userId: 'owner-1', organizationId: newOrgId, role: 'OWNER' },
    });
    // Every id remapped: no original id survives, references consistent.
    const product = (created.product as Record<string, unknown>[])[0];
    expect(product.id).not.toBe('p1');
    expect(product.organizationId).toBe(newOrgId);
    const levels = created.stockLevel as Record<string, unknown>[];
    expect(levels.map((l) => l.quantity).sort()).toEqual([3, 7]);
    expect(levels.every((l) => l.productId === product.id)).toBe(true);
    const order = (created.salesOrder as Record<string, unknown>[])[0];
    const invoice = (created.invoice as Record<string, unknown>[])[0];
    expect(invoice.orderId).toBe(order.id);
    expect(invoice.number).toBe('FAC-2026-0003'); // preserved
    // Counter rebuilt at the imported maximum.
    expect(tx.invoiceCounter.create).toHaveBeenCalledWith({
      data: { organizationId: newOrgId, year: 2026, lastNumber: 3 },
    });
    // Notification dedupe key + params remapped to the new product id.
    const notification = (created.notification as Record<string, unknown>[])[0];
    expect(notification.dedupeKey).toBe(`low-stock:${product.id}`);
    expect((notification.params as Record<string, unknown>).productId).toBe(product.id);
    // Round-3 rows remapped with consistent references.
    const lots = created.lot as Record<string, unknown>[];
    expect(lots).toHaveLength(2);
    expect(lots.every((l) => l.productId === product.id)).toBe(true);
    expect(lots.map((l) => l.quantity).sort()).toEqual([3, 7]);
    const note = (created.deliveryNote as Record<string, unknown>[])[0];
    expect(note.orderId).toBe(order.id);
    expect(note.number).toBe('BL-2026-0002');
    expect(tx.deliveryNoteCounter.create).toHaveBeenCalledWith({
      data: { organizationId: newOrgId, year: 2026, lastNumber: 2 },
    });
    const expense = (created.expense as Record<string, unknown>[])[0];
    expect(expense.amount).toBe('8500.00');
    expect(expense.supplierId).not.toBe('sup-1');
    const receipt = (created.purchaseReceipt as Record<string, unknown>[])[0];
    expect(receipt.total).toBe('2800.00');
    expect(receipt.productId).toBe(product.id);
    // Order-line lot allocations point at the remapped lot.
    const orderItem = (created.salesOrderItem as Record<string, unknown>[])[0];
    const allocations = orderItem.lotAllocations as Record<string, unknown>[];
    expect(allocations[0].lotId).toBe(lots.find((l) => l.lotNumber === 'A')?.id);
    // v0.6 rows remapped with consistent references.
    const customer = (created.customer as Record<string, unknown>[])[0];
    expect(customer.discountPercent).toBe('5.00');
    const promo = (created.promoCode as Record<string, unknown>[])[0];
    expect(promo.id).not.toBe('promo-1');
    expect(promo.customerId).toBe(customer.id);
    expect(order.promoCodeId).toBe(promo.id);
    expect(order.discountTotal).toBe('100.00');
    expect(order.discountLabel).toBe('BIENVENUE10 (-10%)');
    expect(invoice.discountHt).toBe('100.00');
    expect(invoice.discountLabel).toBe('BIENVENUE10 (-10%)');
    const employee = (created.employee as Record<string, unknown>[])[0];
    expect(employee.id).not.toBe('emp-1');
    expect(employee.organizationId).toBe(newOrgId);
    expect((created.attendance as Record<string, unknown>[])[0].employeeId).toBe(employee.id);
    const leave = (created.leaveRequest as Record<string, unknown>[])[0];
    expect(leave.employeeId).toBe(employee.id);
    expect(leave.decidedById).toBe('owner-1'); // importer, not exported id
    const run = (created.payrollRun as Record<string, unknown>[])[0];
    expect(run.createdById).toBe('owner-1');
    const slip = (created.payslip as Record<string, unknown>[])[0];
    expect(slip.payrollRunId).toBe(run.id);
    expect(slip.employeeId).toBe(employee.id);
    expect(slip.net).toBe('7000.00');
    // Document metadata is NOT recreated as a row without its blob.
    expect(tx.employeeDocument.createMany).not.toHaveBeenCalled();
    expect(tx.employeeDocument.create).not.toHaveBeenCalled();
    // Exactly one default warehouse.
    const warehouses = created.warehouse as Record<string, unknown>[];
    expect(warehouses.filter((w) => w.isDefault)).toHaveLength(1);
  });

  it('suffixes the name with (imported) on slug clash', async () => {
    const { service, prisma, tx } = make(true);
    // First lookup (alpha) taken, second (alpha-imported) free.
    prisma.organization.findUnique
      .mockResolvedValueOnce({ id: 'org-existing' })
      .mockResolvedValueOnce(null);
    await service.import(owner, sampleBackup());
    const data = (tx.organization.create.mock.calls[0][0] as { data: Record<string, string> }).data;
    expect(data.name).toBe('Alpha (imported)');
    expect(data.slug).toBe('alpha-imported');
  });

  it('rejects invalid backups with 400 and creates nothing', async () => {
    const cases: [string, unknown][] = [
      ['wrong schemaVersion', { ...sampleBackup(), schemaVersion: 2 }],
      [
        'unknown product reference',
        {
          ...sampleBackup(),
          stockLevels: [
            { id: 'sl-x', productId: 'ghost', warehouseId: 'wh-1', quantity: 1 },
          ],
        },
      ],
      [
        'levels do not sum to stock',
        {
          ...sampleBackup(),
          stockLevels: [
            { id: 'sl-1', productId: 'p1', warehouseId: 'wh-1', quantity: 4 },
          ],
        },
      ],
      [
        'bad ICE',
        {
          ...sampleBackup(),
          organization: { name: 'Alpha', ice: '123' },
        },
      ],
      [
        'lots do not sum to the stock level',
        {
          ...sampleBackup(),
          lots: [
            { id: 'lot-1', productId: 'p1', warehouseId: 'wh-1', lotNumber: 'A', expiryDate: null, quantity: 5 },
            { id: 'lot-2', productId: 'p1', warehouseId: 'wh-2', lotNumber: 'B', expiryDate: null, quantity: 3 },
          ],
        },
      ],
      [
        'lots for a non-trackLots product',
        {
          ...sampleBackup(),
          products: [{ ...sampleBackup().products[0], trackLots: false }],
        },
      ],
      [
        'delivery note for unknown order',
        {
          ...sampleBackup(),
          deliveryNotes: [
            { ...sampleBackup().deliveryNotes[0], orderId: 'ghost' },
          ],
        },
      ],
      [
        'expense amount zero',
        {
          ...sampleBackup(),
          expenses: [{ ...sampleBackup().expenses[0], amount: '0.00' }],
        },
      ],
      [
        'promo for unknown customer',
        {
          ...sampleBackup(),
          promoCodes: [{ ...sampleBackup().promoCodes[0], customerId: 'ghost' }],
        },
      ],
      [
        'order promo reference unknown',
        {
          ...sampleBackup(),
          orders: [{ ...sampleBackup().orders[0], promoCodeId: 'ghost' }],
        },
      ],
      [
        'attendance for unknown employee',
        {
          ...sampleBackup(),
          attendance: [{ ...sampleBackup().attendance[0], employeeId: 'ghost' }],
        },
      ],
      [
        'payslip for unknown payroll run',
        {
          ...sampleBackup(),
          payslips: [{ ...sampleBackup().payslips[0], payrollRunId: 'ghost' }],
        },
      ],
      [
        'payslip amounts do not reconcile',
        {
          ...sampleBackup(),
          payslips: [{ ...sampleBackup().payslips[0], net: '1.00' }],
        },
      ],
      [
        'employee document carrying a blob',
        {
          ...sampleBackup(),
          employeeDocuments: [
            { ...sampleBackup().employeeDocuments[0], data: 'aGVsbG8=' },
          ],
        },
      ],
      [
        'duplicate promo code',
        {
          ...sampleBackup(),
          promoCodes: [
            ...sampleBackup().promoCodes,
            { ...sampleBackup().promoCodes[0], id: 'promo-2', code: 'bienvenue10' },
          ],
        },
      ],
      [
        'duplicate payroll period',
        {
          ...sampleBackup(),
          payrollRuns: [
            ...sampleBackup().payrollRuns,
            { ...sampleBackup().payrollRuns[0], id: 'run-2' },
          ],
        },
      ],
      [
        'duplicate sku',
        {
          ...sampleBackup(),
          products: [
            ...sampleBackup().products,
            { ...sampleBackup().products[0], id: 'p2' },
          ],
        },
      ],
    ];
    for (const [label, backup] of cases) {
      const { service, prisma, tx } = make();
      await expect(service.import(owner, backup)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.withOrganization).not.toHaveBeenCalled();
      expect(tx.organization.create).not.toHaveBeenCalled();
      void label;
    }
  });

  it('imports a pre-v0.6 backup without the new collections/fields', async () => {
    const backup = sampleBackup() as Record<string, unknown>;
    for (const name of [
      'promoCodes', 'employees', 'attendance', 'leaveRequests',
      'payrollRuns', 'payslips', 'employeeDocuments',
    ]) {
      delete backup[name];
    }
    const customers = backup.customers as Record<string, unknown>[];
    delete customers[0].discountPercent;
    const orders = backup.orders as Record<string, unknown>[];
    delete orders[0].discountTotal;
    delete orders[0].discountLabel;
    delete orders[0].promoCodeId;
    const invoices = backup.invoices as Record<string, unknown>[];
    delete invoices[0].discountHt;
    delete invoices[0].discountLabel;
    const { service, created } = make();
    const result = await service.import(owner, backup);
    expect(result.counts).toMatchObject({
      promoCodes: 0,
      employees: 0,
      payslips: 0,
      employeeDocumentsSkipped: 0,
    });
    expect((created.customer as Record<string, unknown>[])[0].discountPercent).toBe('0.00');
    const order = (created.salesOrder as Record<string, unknown>[])[0];
    expect(order.discountTotal).toBe('0.00');
    expect(order.discountLabel).toBeNull();
    expect(order.promoCodeId).toBeNull();
    const invoice = (created.invoice as Record<string, unknown>[])[0];
    expect(invoice.discountHt).toBe('0.00');
    expect(invoice.discountLabel).toBeNull();
  });

  it('caps total rows at 20000', () => {
    const backup = sampleBackup();
    backup.movements = Array.from({ length: 20001 }, (_, i) => ({
      id: `m${i}`,
      productId: 'p1',
      warehouseId: 'wh-1',
      quantity: 1,
      reason: 'x',
    }));
    expect(() => validateBackup(backup)).toThrow(/too many rows/);
  });
});

describe('BackupService.import lot backfill', () => {
  it('creates LEGACY lots when a trackLots product has none in the backup', async () => {
    const backup = { ...sampleBackup(), lots: [] };
    const created: Record<string, unknown[]> = {};
    const delegate = (name: string) => ({
      createMany: jest.fn(async ({ data }: never) => {
        created[name] = data as unknown[];
        return { count: (data as unknown[]).length };
      }),
      create: jest.fn(async ({ data }: never) => ({
        id: `new-${name}`,
        ...(data as object),
      })),
    });
    const tx: Record<string, ReturnType<typeof delegate>> = {};
    for (const name of [
      'organization', 'membership', 'warehouse', 'category', 'product',
      'stockLevel', 'stockMovement', 'customer', 'supplier', 'salesOrder',
      'salesOrderItem', 'purchaseOrder', 'purchaseOrderItem', 'invoice',
      'invoiceCounter', 'deliveryNote', 'deliveryNoteCounter', 'lot',
      'expense', 'purchaseReceipt', 'promoCode', 'employee', 'attendance',
      'leaveRequest', 'payrollRun', 'payslip', 'employeeDocument',
      'customerReturn', 'customerReturnItem', 'customerReturnCounter',
      'notification', 'auditEvent',
    ]) {
      tx[name] = delegate(name);
    }
    tx.organization.create = jest.fn(async ({ data }: never) => ({
      id: 'org-imported',
      ...(data as object),
    }));
    const prisma = {
      organization: { findUnique: jest.fn().mockResolvedValue(null) },
      withOrganization: jest.fn(
        async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx),
      ),
    };
    const service = new BackupService(prisma as never, fakeAudit() as never);
    await service.import(owner, backup);
    const lots = created.lot as Record<string, unknown>[];
    expect(lots).toHaveLength(2);
    expect(lots.every((l) => l.lotNumber === 'LEGACY' && l.expiryDate === null)).toBe(true);
    expect(lots.map((l) => l.quantity).sort()).toEqual([3, 7]);
  });
});
