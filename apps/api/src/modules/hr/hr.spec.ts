import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuthContext, PERMISSIONS_KEY } from '../common/common';
import { HrController } from './hr.controller';
import { HrService } from './hr.service';
import { computePayroll, unpaidLeaveDatesInMonth } from './payroll';

const admin: AuthContext = { userId: 'user-1', organizationId: 'org-1', role: 'ADMIN' };
const member: AuthContext = { userId: 'user-2', organizationId: 'org-1', role: 'MEMBER' };

/* ------------------------------------------------------------ payroll math
 * Every figure below is hand-computed from the formula documented in
 * payroll.ts (LF2025-style). Amounts in cents unless noted.
 */
describe('computePayroll (hand-checked)', () => {
  it('salary 8500, 0 absent, 0 dependents', () => {
    // cnss 4.48% × min(8500, 6000) = 268.80; amo 2.26% × 8500 = 192.10
    // frais pro 25% × 8500 = 2125.00 (gross > 6500)
    // taxable 5914.10 → annual 70969.20
    // annual IR = 10%×20000 + 20%×10969.20 = 4193.84 → monthly 349.49
    // (249.49 would be the figure with 2 dependents: 349.49 − 2×50.)
    const r = computePayroll({ baseSalaryCents: 850_000, absentDays: 0, dependents: 0 });
    expect(r.grossCents).toBe(850_000);
    expect(r.cnssCents).toBe(26_880);
    expect(r.amoCents).toBe(19_210);
    expect(r.professionalExpensesCents).toBe(212_500);
    expect(r.taxableCents).toBe(591_410);
    expect(r.irCents).toBe(34_949);
    expect(r.netCents).toBe(768_961); // 7 689.61 MAD
    expect(r.workedDays).toBe(26);
  });

  it('CNSS base capped at 6000 (salary 20000), frais pro capped', () => {
    // cnss 268.80 (cap); amo 452.00; frais 25%×20000=5000 → cap 2916.67
    // taxable 16362.53 → annual 196350.36
    // annual IR = 2000+4000+6000+27200+37%×16350.36 = 45249.63
    // monthly IR 3770.80; net 15508.40
    const r = computePayroll({ baseSalaryCents: 2_000_000, absentDays: 0, dependents: 0 });
    expect(r.cnssBaseCents).toBe(600_000);
    expect(r.cnssCents).toBe(26_880);
    expect(r.amoCents).toBe(45_200);
    expect(r.professionalExpensesCents).toBe(291_667);
    expect(r.taxableCents).toBe(1_636_253);
    expect(r.irCents).toBe(377_080);
    expect(r.netCents).toBe(1_550_840);
  });

  it('absent days prorate gross over 26 working days', () => {
    // salary 8500, 2 absent: gross 8500×24/26 = 7846.15
    // cnss 268.80 (still capped); amo 2.26%×7846.15 = 177.32
    // frais 25% = 1961.54; taxable 5438.49 → annual 65261.88
    // annual IR = 2000 + 20%×5261.88 = 3052.38 → monthly 254.36
    const r = computePayroll({ baseSalaryCents: 850_000, absentDays: 2, dependents: 0 });
    expect(r.grossCents).toBe(784_615);
    expect(r.cnssCents).toBe(26_880);
    expect(r.amoCents).toBe(17_732);
    expect(r.professionalExpensesCents).toBe(196_154);
    expect(r.taxableCents).toBe(543_849);
    expect(r.irCents).toBe(25_436);
    expect(r.netCents).toBe(714_567); // 7846.15 − 268.80 − 177.32 − 254.36 = 7 145.67 MAD
    expect(r.workedDays).toBe(24);
  });

  it('dependents allowance: 50 MAD each, capped at 6, floored at IR', () => {
    const three = computePayroll({ baseSalaryCents: 850_000, absentDays: 0, dependents: 3 });
    expect(three.irCents).toBe(34_949 - 15_000);
    expect(three.netCents).toBe(783_961);

    const ten = computePayroll({ baseSalaryCents: 850_000, absentDays: 0, dependents: 10 });
    expect(ten.dependentsApplied).toBe(6);
    expect(ten.irCents).toBe(34_949 - 30_000);

    // Low salary: no IR, allowance cannot make IR negative.
    const low = computePayroll({ baseSalaryCents: 300_000, absentDays: 0, dependents: 6 });
    expect(low.irCents).toBe(0);
    expect(low.dependentAllowanceCents).toBe(0);
  });

  it('low salary: 35% frais pro, CNSS uncapped, zero IR', () => {
    // salary 3000: cnss 134.40; amo 67.80; frais 35% = 1050.00
    // taxable 1747.80 → annual 20973.60 ≤ 40000 → IR 0; net 2797.80
    const r = computePayroll({ baseSalaryCents: 300_000, absentDays: 0, dependents: 0 });
    expect(r.cnssCents).toBe(13_440);
    expect(r.amoCents).toBe(6_780);
    expect(r.professionalExpensesCents).toBe(105_000);
    expect(r.rates.professionalExpensesPercent).toBe(35);
    expect(r.irCents).toBe(0);
    expect(r.netCents).toBe(279_780);
  });

  it('frais pro rate switches above 6500 gross; full absence zeroes pay', () => {
    const at = computePayroll({ baseSalaryCents: 650_000, absentDays: 0, dependents: 0 });
    expect(at.rates.professionalExpensesPercent).toBe(35);
    expect(at.professionalExpensesCents).toBe(227_500);
    const above = computePayroll({ baseSalaryCents: 650_100, absentDays: 0, dependents: 0 });
    expect(above.rates.professionalExpensesPercent).toBe(25);
    expect(above.professionalExpensesCents).toBe(162_525);

    const none = computePayroll({ baseSalaryCents: 850_000, absentDays: 30, dependents: 0 });
    expect(none.workedDays).toBe(0);
    expect(none.grossCents).toBe(0);
    expect(none.netCents).toBe(0);
  });

  it('unpaid leave dates exclude Sundays and clip to the month', () => {
    // Dec 2026: Sundays are 6, 13, 20, 27.
    expect(
      unpaidLeaveDatesInMonth(new Date('2026-12-04T00:00:00Z'), new Date('2026-12-08T00:00:00Z'), 2026, 12),
    ).toEqual(['2026-12-04', '2026-12-05', '2026-12-07', '2026-12-08']);
    expect(
      unpaidLeaveDatesInMonth(new Date('2026-11-30T00:00:00Z'), new Date('2026-12-02T00:00:00Z'), 2026, 12),
    ).toEqual(['2026-12-01', '2026-12-02']);
  });
});

/* ------------------------------------------------------------------- RBAC */
describe('HR endpoint permissions (declared metadata)', () => {
  const perms = (method: string) =>
    Reflect.getMetadata(
      PERMISSIONS_KEY,
      (HrController.prototype as never)[method],
    ) as string[];

  it('reads are hr:read, writes hr:manage (both ADMIN/OWNER only)', () => {
    for (const m of [
      'listEmployees', 'getEmployee', 'listAttendance', 'listLeaveRequests',
      'createLeaveRequest', 'listPayrollRuns', 'getPayrollRun', 'payslipPdf',
      'listDocuments', 'downloadDocument',
    ]) {
      expect(perms(m)).toEqual(['hr:read']);
    }
    for (const m of [
      'createEmployee', 'updateEmployee', 'archiveEmployee', 'restoreEmployee',
      'upsertAttendance', 'approveLeaveRequest', 'rejectLeaveRequest',
      'createPayrollRun', 'finalizePayrollRun', 'uploadDocument', 'deleteDocument',
    ]) {
      expect(perms(m)).toEqual(['hr:manage']);
    }
  });
});

/* --------------------------------------------------------- mocked service */
const employeeRow = (o: Record<string, unknown> = {}) => ({
  id: 'emp-1',
  organizationId: 'org-1',
  firstName: 'Sara',
  lastName: 'Benali',
  email: null,
  phone: null,
  cin: null,
  position: 'Comptable',
  department: null,
  contractType: 'CDI',
  hireDate: new Date('2026-01-05T00:00:00Z'),
  endDate: null,
  baseSalary: '8500.00',
  dependents: 0,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

function make() {
  const prisma = {
    employee: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn(async ({ data }: never) => employeeRow(data as Record<string, unknown>)),
      update: jest.fn(async ({ data }: never) => employeeRow(data as Record<string, unknown>)),
    },
    attendance: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn(async ({ create }: never) => ({
        id: 'att-1',
        ...(create as object),
        employee: { firstName: 'Sara', lastName: 'Benali' },
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    },
    leaveRequest: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: never) => ({
        id: 'leave-1',
        status: 'PENDING',
        decidedById: null,
        ...(data as object),
        employee: { firstName: 'Sara', lastName: 'Benali' },
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      update: jest.fn(async ({ data }: never) => ({
        id: 'leave-1',
        organizationId: 'org-1',
        employeeId: 'emp-1',
        type: 'ANNUAL',
        startDate: new Date('2026-12-21T00:00:00Z'),
        endDate: new Date('2026-12-24T00:00:00Z'),
        reason: null,
        ...(data as object),
        employee: { firstName: 'Sara', lastName: 'Benali' },
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    },
    payrollRun: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: never) => ({
        id: 'run-1',
        status: 'DRAFT',
        finalizedAt: null,
        ...(data as object),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      update: jest.fn(async ({ data }: never) => ({
        id: 'run-1',
        organizationId: 'org-1',
        periodYear: 2026,
        periodMonth: 12,
        status: 'DRAFT',
        createdById: 'user-1',
        finalizedAt: null,
        ...(data as object),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payslip: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn(),
    },
    employeeDocument: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn(async ({ data }: never) => {
        const { data: _blob, ...rest } = data as Record<string, unknown>;
        return { id: 'doc-1', createdAt: new Date(), ...rest };
      }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    organization: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Atlas SARL' }),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    user: { findUnique: jest.fn().mockResolvedValue({ fullName: 'Admin' }) },
  };
  // Fake withOrganization: the fake itself is the tx client, so
  // delegate + audit assertions keep working inside the wrap.
  (prisma as Record<string, unknown>).withOrganization = jest.fn(
    async (_org: string, cb: (tx: never) => Promise<unknown>) =>
      cb(prisma as never),
  );
  const auditActions = () =>
    prisma.auditEvent.create.mock.calls.map(
      (c) => (c[0] as { data: { action: string } }).data.action,
    );
  return {
    service: new HrService(prisma as never),
    prisma: prisma as unknown as Record<string, Record<string, jest.Mock>>,
    auditActions,
  };
}

describe('employees', () => {
  it('creates tenant-scoped, serialises salary, audits', async () => {
    const { service, prisma, auditActions } = make();
    const created = await service.createEmployee(admin, {
      firstName: 'Sara',
      lastName: 'Benali',
      position: 'Comptable',
      hireDate: '2026-01-05',
      baseSalary: 8500,
    });
    expect(created.baseSalary).toBe('8500.00');
    expect(created.fullName).toBe('Sara Benali');
    expect(prisma.employee.create.mock.calls[0][0].data).toMatchObject({
      organizationId: 'org-1',
      contractType: 'CDI',
      baseSalary: '8500.00',
    });
    expect(auditActions()).toContain('employee.create');
  });

  it('cross-tenant employee is 404 for get/update/archive', async () => {
    const { service, prisma } = make();
    prisma.employee.findFirst.mockResolvedValue(null);
    const other = { ...admin, organizationId: 'org-2' };
    await expect(service.getEmployee('org-2', 'emp-1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.updateEmployee(other, 'emp-1', { position: 'X' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.archiveEmployee(other, 'emp-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.employee.findFirst).toHaveBeenCalledWith({
      where: { id: 'emp-1', organizationId: 'org-2' },
    });
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it('archive is soft and idempotent; endDate before hireDate rejected', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employee.findFirst.mockResolvedValue(employeeRow());
    await service.archiveEmployee(admin, 'emp-1');
    expect(prisma.employee.update.mock.calls[0][0].data.archivedAt).toBeInstanceOf(Date);
    expect(auditActions()).toContain('employee.archive');

    prisma.employee.findFirst.mockResolvedValue(
      employeeRow({ archivedAt: new Date() }),
    );
    await service.archiveEmployee(admin, 'emp-1');
    expect(prisma.employee.update).toHaveBeenCalledTimes(1);

    await expect(
      service.createEmployee(admin, {
        firstName: 'A', lastName: 'B', position: 'X',
        hireDate: '2026-02-01', endDate: '2026-01-01', baseSalary: 1000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('attendance & leave', () => {
  it('upsert is keyed by employee+date and tenant-checks the employee', async () => {
    const { service, prisma } = make();
    prisma.employee.findFirst.mockResolvedValue(employeeRow());
    const row = await service.upsertAttendance(admin, {
      employeeId: 'emp-1',
      date: '2026-12-02',
      status: 'ABSENT',
    });
    expect(row.date).toBe('2026-12-02');
    expect(prisma.attendance.upsert.mock.calls[0][0].where).toEqual({
      employeeId_date: {
        employeeId: 'emp-1',
        date: new Date('2026-12-02T00:00:00Z'),
      },
    });

    prisma.employee.findFirst.mockResolvedValue(null);
    await expect(
      service.upsertAttendance({ ...admin, organizationId: 'org-2' }, {
        employeeId: 'emp-1', date: '2026-12-02', status: 'PRESENT',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('list by month uses [month start, next month) bounds', async () => {
    const { service, prisma } = make();
    await service.listAttendance('org-1', { year: 2026, month: 12 });
    expect(prisma.attendance.findMany.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      date: {
        gte: new Date('2026-12-01T00:00:00Z'),
        lt: new Date('2027-01-01T00:00:00Z'),
      },
    });
  });

  it('leave create rejects overlap; decide only from PENDING', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employee.findFirst.mockResolvedValue(employeeRow());
    prisma.leaveRequest.findFirst.mockResolvedValue({ id: 'leave-x' });
    await expect(
      service.createLeaveRequest(member, {
        employeeId: 'emp-1', type: 'ANNUAL',
        startDate: '2026-12-21', endDate: '2026-12-24',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.leaveRequest.findFirst.mockResolvedValue(null);
    const created = await service.createLeaveRequest(member, {
      employeeId: 'emp-1', type: 'ANNUAL',
      startDate: '2026-12-21', endDate: '2026-12-24',
    });
    expect(created.status).toBe('PENDING');

    prisma.leaveRequest.findFirst.mockResolvedValue({
      id: 'leave-1', organizationId: 'org-1', employeeId: 'emp-1',
      type: 'ANNUAL', status: 'PENDING',
    });
    const approved = await service.approveLeaveRequest(admin, 'leave-1');
    expect(approved.status).toBe('APPROVED');
    expect(approved.decidedById).toBe('user-1');
    expect(auditActions()).toEqual(
      expect.arrayContaining(['leave.create', 'leave.approve']),
    );

    prisma.leaveRequest.findFirst.mockResolvedValue({
      id: 'leave-1', organizationId: 'org-1', employeeId: 'emp-1',
      type: 'ANNUAL', status: 'APPROVED',
    });
    await expect(service.rejectLeaveRequest(admin, 'leave-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.leaveRequest.findFirst.mockResolvedValue(null);
    await expect(
      service.approveLeaveRequest({ ...admin, organizationId: 'org-2' }, 'leave-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('payroll runs', () => {
  const runRow = (o: Record<string, unknown> = {}) => ({
    id: 'run-1',
    organizationId: 'org-1',
    periodYear: 2026,
    periodMonth: 12,
    status: 'DRAFT',
    totalGross: '28500.00',
    totalNet: '23198.01',
    totalWithheld: '5301.99',
    createdById: 'user-1',
    finalizedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    payslips: [],
    ...o,
  });

  it('creates run + payslips with hand-checked totals, audits', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employee.findMany.mockResolvedValue([
      employeeRow(),
      employeeRow({ id: 'emp-2', firstName: 'Omar', lastName: 'Rami', baseSalary: '20000.00' }),
    ]);
    prisma.payrollRun.findFirst
      .mockResolvedValueOnce(null) // existing check
      .mockResolvedValue(runRow()); // read-back inside tx
    const run = await service.createPayrollRun(admin, { periodYear: 2026, periodMonth: 12 });
    expect(run.totalGross).toBe('28500.00');
    expect(run.totalNet).toBe('23198.01'); // 7689.61 + 15508.40
    expect(run.totalWithheld).toBe('5301.99');
    const slips = prisma.payslip.createMany.mock.calls[0][0].data;
    expect(slips).toHaveLength(2);
    expect(slips[0]).toMatchObject({
      payrollRunId: 'run-1', employeeId: 'emp-1',
      gross: '8500.00', cnss: '268.80', amo: '192.10', ir: '349.49', net: '7689.61',
    });
    expect(slips[1]).toMatchObject({ cnss: '268.80', net: '15508.40' });
    expect(auditActions()).toContain('payroll.create');
    // Payroll runs in one org-scoped transaction (the former
    // $transaction), with the long-path timeout.
    expect(
      (prisma as unknown as { withOrganization: jest.Mock })
        .withOrganization,
    ).toHaveBeenCalledWith('org-1', expect.any(Function), {
      timeout: 55_000,
    });
  });

  it('dedupes ABSENT marks inside approved unpaid leave', async () => {
    const { service, prisma } = make();
    prisma.employee.findMany.mockResolvedValue([employeeRow()]);
    prisma.attendance.findMany.mockResolvedValue([
      { employeeId: 'emp-1', date: new Date('2026-12-02T00:00:00Z') },
      { employeeId: 'emp-1', date: new Date('2026-12-03T00:00:00Z') },
    ]);
    prisma.leaveRequest.findMany.mockResolvedValue([
      {
        employeeId: 'emp-1',
        startDate: new Date('2026-12-03T00:00:00Z'),
        endDate: new Date('2026-12-04T00:00:00Z'),
      },
    ]);
    prisma.payrollRun.findFirst.mockResolvedValueOnce(null).mockResolvedValue(runRow());
    await service.createPayrollRun(admin, { periodYear: 2026, periodMonth: 12 });
    const slip = prisma.payslip.createMany.mock.calls[0][0].data[0];
    // 2, 3 (absent) + 3, 4 (unpaid leave) = 3 distinct unpaid days.
    expect(slip.absentDays).toBe(3);
    expect(slip.workedDays).toBe(23);
    expect(slip.gross).toBe('7519.23');
    expect(slip.net).toBe('6873.70');
  });

  it('recomputes a DRAFT run in place; FINALIZED is immutable (409)', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employee.findMany.mockResolvedValue([employeeRow()]);
    prisma.payrollRun.findFirst
      .mockResolvedValueOnce(runRow()) // existing DRAFT
      .mockResolvedValue(runRow());
    await service.createPayrollRun(admin, { periodYear: 2026, periodMonth: 12 });
    expect(prisma.payslip.deleteMany).toHaveBeenCalledWith({
      where: { payrollRunId: 'run-1' },
    });
    expect(prisma.payrollRun.update).toHaveBeenCalled();
    expect(prisma.payrollRun.create).not.toHaveBeenCalled();
    expect(auditActions()).toContain('payroll.recompute');

    const again = make();
    again.prisma.payrollRun.findFirst.mockResolvedValue(
      runRow({ status: 'FINALIZED' }),
    );
    await expect(
      again.service.createPayrollRun(admin, { periodYear: 2026, periodMonth: 12 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(again.prisma.payslip.createMany).not.toHaveBeenCalled();
  });

  it('finalize transitions DRAFT once and is idempotent', async () => {
    const { service, prisma, auditActions } = make();
    prisma.payrollRun.findFirst
      .mockResolvedValueOnce(runRow())
      .mockResolvedValue(runRow({ status: 'FINALIZED', finalizedAt: new Date() }));
    const run = await service.finalizePayrollRun(admin, 'run-1');
    expect(run.status).toBe('FINALIZED');
    expect(prisma.payrollRun.updateMany.mock.calls[0][0].where).toEqual({
      id: 'run-1', organizationId: 'org-1', status: 'DRAFT',
    });
    expect(auditActions()).toContain('payroll.finalize');

    const again = make();
    again.prisma.payrollRun.findFirst.mockResolvedValue(
      runRow({ status: 'FINALIZED' }),
    );
    await again.service.finalizePayrollRun(admin, 'run-1');
    expect(again.prisma.payrollRun.updateMany).not.toHaveBeenCalled();
  });

  it('payslip PDF is tenant-scoped and renders a PDF', async () => {
    const { service, prisma } = make();
    prisma.payslip.findFirst.mockResolvedValue({
      id: 'slip-1',
      payrollRunId: 'run-1',
      employeeId: 'emp-1',
      employeeName: 'Sara Benali',
      position: 'Comptable',
      baseSalary: '8500.00',
      workedDays: 26,
      absentDays: 0,
      gross: '8500.00',
      cnss: '268.80',
      amo: '192.10',
      ir: '349.49',
      net: '7689.61',
      breakdown: { professionalExpensesCents: 212_500, taxableCents: 591_410 },
      payrollRun: { periodYear: 2026, periodMonth: 12, status: 'FINALIZED' },
    });
    const { buffer, filename } = await service.payslipPdf(admin, 'slip-1', 'fr');
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
    expect(filename).toBe('payslip-2026-12-Sara-Benali.pdf');
    expect(prisma.payslip.findFirst.mock.calls[0][0].where).toEqual({
      id: 'slip-1',
      payrollRun: { organizationId: 'org-1' },
    });

    prisma.payslip.findFirst.mockResolvedValue(null);
    await expect(
      service.payslipPdf({ ...admin, organizationId: 'org-2' }, 'slip-1', 'en'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('documents', () => {
  const pdfBase64 = Buffer.from('%PDF-1.4 fake contract').toString('base64');

  it('uploads base64 pdf, returns metadata without blob, audits', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employee.findFirst.mockResolvedValue(employeeRow());
    const doc = await service.uploadDocument(admin, 'emp-1', {
      name: 'contrat.pdf',
      mimeType: 'application/pdf',
      dataBase64: pdfBase64,
    });
    expect(doc).toMatchObject({ name: 'contrat.pdf', mimeType: 'application/pdf' });
    expect(doc).not.toHaveProperty('data');
    expect(doc.sizeBytes).toBe(Buffer.from('%PDF-1.4 fake contract').length);
    expect(auditActions()).toContain('document.upload');

    await service.listDocuments('org-1', 'emp-1');
    const select = prisma.employeeDocument.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('data');
  });

  it('rejects mime/content mismatch, bad base64 and >2MB payloads', async () => {
    const { service, prisma } = make();
    prisma.employee.findFirst.mockResolvedValue(employeeRow());
    await expect(
      service.uploadDocument(admin, 'emp-1', {
        name: 'x.png', mimeType: 'image/png', dataBase64: pdfBase64,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.uploadDocument(admin, 'emp-1', {
        name: 'x.pdf', mimeType: 'application/pdf', dataBase64: 'not!base64',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const big = Buffer.concat([
      Buffer.from('%PDF-'),
      Buffer.alloc(2 * 1024 * 1024),
    ]).toString('base64');
    await expect(
      service.uploadDocument(admin, 'emp-1', {
        name: 'big.pdf', mimeType: 'application/pdf', dataBase64: big,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.employeeDocument.create).not.toHaveBeenCalled();
  });

  it('download/delete are tenant-scoped (404 cross-tenant)', async () => {
    const { service, prisma, auditActions } = make();
    prisma.employeeDocument.findFirst.mockResolvedValue({
      id: 'doc-1',
      organizationId: 'org-1',
      employeeId: 'emp-1',
      name: 'contrat signé.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4,
      data: Buffer.from('%PDF'),
      uploadedById: 'user-1',
      createdAt: new Date(),
    });
    const download = await service.downloadDocument(member, 'doc-1');
    expect(download.filename).toBe('contrat-signe.pdf');
    expect(download.buffer.toString()).toBe('%PDF');

    const removed = await service.deleteDocument(admin, 'doc-1');
    expect(removed.deleted).toBe(true);
    expect(prisma.employeeDocument.deleteMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', organizationId: 'org-1' },
    });
    expect(auditActions()).toEqual(
      expect.arrayContaining(['document.download', 'document.delete']),
    );

    prisma.employeeDocument.findFirst.mockResolvedValue(null);
    await expect(
      service.downloadDocument({ ...member, organizationId: 'org-2' }, 'doc-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.deleteDocument({ ...admin, organizationId: 'org-2' }, 'doc-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
