import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  isUniqueConstraintError,
  moneyNumber,
  moneyString,
} from '../common/common';
import {
  CreateEmployeeDto,
  CreateLeaveRequestDto,
  CreatePayrollRunDto,
  ListAttendanceDto,
  ListEmployeesDto,
  ListLeaveRequestsDto,
  MAX_DOCUMENT_BYTES,
  UpdateEmployeeDto,
  UploadDocumentDto,
  UpsertAttendanceDto,
} from './hr.dto';
import { generatePayslipPdf } from './payslip.pdf';
import { computePayroll, unpaidLeaveDatesInMonth } from './payroll';

/**
 * HR module: employees, attendance, leave, payroll (CNSS/AMO/IR, see
 * payroll.ts) and employee documents.
 *
 * Tenancy: every query is scoped by the organizationId from the auth
 * context (membership-verified by AuthGuard); ids from another tenant
 * answer 404, never 403, so existence does not leak. RBAC is declared
 * on the controller (hr:read/hr:manage = ADMIN/OWNER only; MEMBER must not see salaries); salary
 * data is never exposed to VIEWER. Every mutation is audit-logged.
 *
 * Payroll runs: one per (organization, year, month). Creating a run for
 * a period that already has a DRAFT run recomputes it (payslips are
 * replaced in one transaction); a FINALIZED run is immutable (409).
 * Employees included: not archived, hired on/before period end, not
 * ended before period start. Mid-month hire/end is NOT prorated — only
 * unpaid absence prorates (26-day convention, payroll.ts).
 */

const cents = (value: unknown) => Math.round(moneyNumber(value) * 100);
const centsString = (value: number) => (value / 100).toFixed(2);

/** Normalise any ISO date/datetime to UTC midnight (date-only semantics). */
export function utcDateOnly(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`"${value}" is not a valid date.`);
  }
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function isoDate(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export function employeeView(employee: Record<string, unknown>) {
  return {
    id: employee.id,
    organizationId: employee.organizationId,
    firstName: employee.firstName,
    lastName: employee.lastName,
    fullName: `${employee.firstName} ${employee.lastName}`,
    email: employee.email ?? null,
    phone: employee.phone ?? null,
    cin: employee.cin ?? null,
    position: employee.position,
    department: employee.department ?? null,
    contractType: employee.contractType ?? 'CDI',
    hireDate: isoDate(employee.hireDate),
    endDate: isoDate(employee.endDate),
    baseSalary: moneyString(employee.baseSalary),
    dependents: employee.dependents ?? 0,
    archivedAt: employee.archivedAt ?? null,
    createdAt: employee.createdAt,
    updatedAt: employee.updatedAt ?? employee.createdAt,
  };
}

export function attendanceView(row: Record<string, unknown>) {
  const employee = row.employee as
    | { firstName: string; lastName: string }
    | null
    | undefined;
  return {
    id: row.id,
    organizationId: row.organizationId,
    employeeId: row.employeeId,
    employeeName: employee ? `${employee.firstName} ${employee.lastName}` : null,
    date: isoDate(row.date),
    status: row.status,
    note: row.note ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  };
}

export function leaveRequestView(row: Record<string, unknown>) {
  const employee = row.employee as
    | { firstName: string; lastName: string }
    | null
    | undefined;
  return {
    id: row.id,
    organizationId: row.organizationId,
    employeeId: row.employeeId,
    employeeName: employee ? `${employee.firstName} ${employee.lastName}` : null,
    type: row.type,
    startDate: isoDate(row.startDate),
    endDate: isoDate(row.endDate),
    status: row.status,
    reason: row.reason ?? null,
    decidedById: row.decidedById ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  };
}

export function payslipView(row: Record<string, unknown>) {
  return {
    id: row.id,
    payrollRunId: row.payrollRunId,
    employeeId: row.employeeId,
    employeeName: row.employeeName,
    position: row.position,
    baseSalary: moneyString(row.baseSalary),
    workedDays: row.workedDays,
    absentDays: row.absentDays,
    gross: moneyString(row.gross),
    cnss: moneyString(row.cnss),
    amo: moneyString(row.amo),
    ir: moneyString(row.ir),
    net: moneyString(row.net),
    breakdown: row.breakdown ?? null,
    createdAt: row.createdAt,
  };
}

export function payrollRunView(row: Record<string, unknown>) {
  const payslips = row.payslips as Record<string, unknown>[] | undefined;
  return {
    id: row.id,
    organizationId: row.organizationId,
    periodYear: row.periodYear,
    periodMonth: row.periodMonth,
    status: row.status,
    totalGross: moneyString(row.totalGross),
    totalNet: moneyString(row.totalNet),
    totalWithheld: moneyString(row.totalWithheld),
    createdById: row.createdById,
    finalizedAt: row.finalizedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
    ...(payslips ? { payslips: payslips.map(payslipView) } : {}),
  };
}

/** Document metadata only — blob bytes never leave via JSON views. */
export function documentView(row: Record<string, unknown>) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    employeeId: row.employeeId,
    name: row.name,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt,
  };
}

/**
 * Document storage abstraction. Today bytes live in the
 * EmployeeDocument.data DB blob (capped at 2 MB, metadata-only in org
 * backups). An object store (S3/R2) can replace this class later; that
 * migration would add a storage-key column and backfill from `data`.
 */
interface DocumentStorage {
  put(input: {
    organizationId: string;
    employeeId: string;
    name: string;
    mimeType: string;
    data: Buffer;
    uploadedById: string;
  }): Promise<Record<string, unknown>>;
  get(
    organizationId: string,
    id: string,
  ): Promise<(Record<string, unknown> & { data: Buffer }) | null>;
  remove(organizationId: string, id: string): Promise<boolean>;
}

class DbBlobDocumentStorage implements DocumentStorage {
  // Constructed per call with the caller's org-scoped transaction
  // client, so document rows run under the same RLS GUC as the rest
  // of the request (never the root client).
  constructor(private readonly tx: TenantTx) {}

  async put(input: {
    organizationId: string;
    employeeId: string;
    name: string;
    mimeType: string;
    data: Buffer;
    uploadedById: string;
  }) {
    const row = await this.tx.employeeDocument.create({
      data: { ...input, data: new Uint8Array(input.data), sizeBytes: input.data.length },
      select: {
        id: true,
        organizationId: true,
        employeeId: true,
        name: true,
        mimeType: true,
        sizeBytes: true,
        uploadedById: true,
        createdAt: true,
      },
    });
    return row as unknown as Record<string, unknown>;
  }

  async get(
    organizationId: string,
    id: string,
  ): Promise<(Record<string, unknown> & { data: Buffer }) | null> {
    const row = await this.tx.employeeDocument.findFirst({
      where: { id, organizationId },
    });
    if (!row) return null;
    return {
      ...(row as unknown as Record<string, unknown>),
      data: Buffer.from(row.data),
    };
  }

  async remove(organizationId: string, id: string) {
    const { count } = await this.tx.employeeDocument.deleteMany({
      where: { id, organizationId },
    });
    return count > 0;
  }
}

/** Magic-byte check so the declared mime type cannot lie about content. */
function assertDocumentContent(mimeType: string, data: Buffer) {
  const isPdf =
    data.length >= 4 && data.subarray(0, 4).toString('latin1') === '%PDF';
  const isPng =
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47;
  const isJpeg = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const ok =
    (mimeType === 'application/pdf' && isPdf) ||
    (mimeType === 'image/png' && isPng) ||
    (mimeType === 'image/jpeg' && isJpeg);
  if (!ok) {
    throw new BadRequestException(
      'File content does not match the declared mime type (pdf, png or jpg only).',
    );
  }
}

/** Safe ASCII filename for Content-Disposition. */
export function safeFilename(name: string, fallback: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

const EMPLOYEE_NAME_INCLUDE = {
  employee: { select: { firstName: true, lastName: true } },
} as const;

@Injectable()
export class HrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  /* ---------------------------------------------------------- employees */

  private async findEmployeeInOrg(tx: TenantTx, organizationId: string, id: string) {
    const employee = await tx.employee.findFirst({
      where: { id, organizationId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    return employee;
  }

  async listEmployees(organizationId: string, query: ListEmployeesDto) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const q = query.q?.trim();
      const employees = await tx.employee.findMany({
        where: {
          organizationId,
          ...(query.includeArchived === 'true' ? {} : { archivedAt: null }),
          ...(q
            ? {
                OR: [
                  { firstName: { contains: q, mode: 'insensitive' as const } },
                  { lastName: { contains: q, mode: 'insensitive' as const } },
                  { email: { contains: q, mode: 'insensitive' as const } },
                  { position: { contains: q, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      });
      return employees.map((e) => employeeView(e as never));
    });
  }

  async getEmployee(organizationId: string, id: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      return employeeView(
        (await this.findEmployeeInOrg(tx, organizationId, id)) as never,
      );
    });
  }

  async createEmployee(auth: AuthContext, dto: CreateEmployeeDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const hireDate = utcDateOnly(dto.hireDate);
      const endDate = dto.endDate ? utcDateOnly(dto.endDate) : null;
      if (endDate && endDate < hireDate) {
        throw new BadRequestException('endDate must be on or after hireDate.');
      }
      const employee = await tx.employee.create({
        data: {
          organizationId: auth.organizationId,
          firstName: dto.firstName,
          lastName: dto.lastName,
          email: dto.email ?? null,
          phone: dto.phone ?? null,
          cin: dto.cin ?? null,
          position: dto.position,
          department: dto.department ?? null,
          contractType: dto.contractType ?? 'CDI',
          hireDate,
          endDate,
          baseSalary: dto.baseSalary.toFixed(2),
          dependents: dto.dependents ?? 0,
        },
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'employee.create',
        'employee',
        employee.id,
        { position: dto.position, contractType: employee.contractType },
        tx,
      );
      return employeeView(employee as never);
    });
  }

  async updateEmployee(auth: AuthContext, id: string, dto: UpdateEmployeeDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findEmployeeInOrg(tx, auth.organizationId, id);
      const data: Record<string, unknown> = {};
      if (dto.firstName !== undefined) data.firstName = dto.firstName;
      if (dto.lastName !== undefined) data.lastName = dto.lastName;
      if (dto.email !== undefined) data.email = dto.email;
      if (dto.phone !== undefined) data.phone = dto.phone;
      if (dto.cin !== undefined) data.cin = dto.cin;
      if (dto.position !== undefined) data.position = dto.position;
      if (dto.department !== undefined) data.department = dto.department;
      if (dto.contractType !== undefined) data.contractType = dto.contractType;
      if (dto.hireDate !== undefined) data.hireDate = utcDateOnly(dto.hireDate);
      if (dto.endDate !== undefined) {
        data.endDate = dto.endDate ? utcDateOnly(dto.endDate) : null;
      }
      if (dto.baseSalary !== undefined) data.baseSalary = dto.baseSalary.toFixed(2);
      if (dto.dependents !== undefined) data.dependents = dto.dependents;

      const hireDate = (data.hireDate as Date | undefined) ?? existing.hireDate;
      const endDate =
        data.endDate !== undefined
          ? (data.endDate as Date | null)
          : existing.endDate;
      if (endDate && endDate < hireDate) {
        throw new BadRequestException('endDate must be on or after hireDate.');
      }

      const employee = await tx.employee.update({
        where: { id },
        data,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'employee.update',
        'employee',
        id,
        { fields: Object.keys(data) },
        tx,
      );
      return employeeView(employee as never);
    });
  }

  /** Soft archive (DELETE). Idempotent: archiving twice is a no-op. */
  async archiveEmployee(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findEmployeeInOrg(tx, auth.organizationId, id);
      if (existing.archivedAt) return employeeView(existing as never);
      const employee = await tx.employee.update({
        where: { id },
        data: { archivedAt: new Date() },
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'employee.archive',
        'employee',
        id,
        null,
        tx,
      );
      return employeeView(employee as never);
    });
  }

  async restoreEmployee(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findEmployeeInOrg(tx, auth.organizationId, id);
      if (!existing.archivedAt) return employeeView(existing as never);
      const employee = await tx.employee.update({
        where: { id },
        data: { archivedAt: null },
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'employee.restore',
        'employee',
        id,
        null,
        tx,
      );
      return employeeView(employee as never);
    });
  }

  /* --------------------------------------------------------- attendance */

  async listAttendance(organizationId: string, query: ListAttendanceDto) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      if (query.employeeId) {
        await this.findEmployeeInOrg(tx, organizationId, query.employeeId);
      }
      const from = new Date(Date.UTC(query.year, query.month - 1, 1));
      const to = new Date(Date.UTC(query.year, query.month, 1));
      const rows = await tx.attendance.findMany({
        where: {
          organizationId,
          date: { gte: from, lt: to },
          ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        },
        include: EMPLOYEE_NAME_INCLUDE,
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      });
      return rows.map((r) => attendanceView(r as never));
    });
  }

  /** Upsert one employee+date mark (quick mark / correction). */
  async upsertAttendance(auth: AuthContext, dto: UpsertAttendanceDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const employee = await this.findEmployeeInOrg(tx, 
        auth.organizationId,
        dto.employeeId,
      );
      if (employee.archivedAt) {
        throw new BadRequestException('Employee is archived.');
      }
      const date = utcDateOnly(dto.date);
      const row = await tx.attendance.upsert({
        where: { employeeId_date: { employeeId: dto.employeeId, date } },
        create: {
          organizationId: auth.organizationId,
          employeeId: dto.employeeId,
          date,
          status: dto.status,
          note: dto.note ?? null,
        },
        update: { status: dto.status, note: dto.note ?? null },
        include: EMPLOYEE_NAME_INCLUDE,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'attendance.upsert',
        'attendance',
        row.id,
        { employeeId: dto.employeeId, date: isoDate(date), status: dto.status },
        tx,
      );
      return attendanceView(row as never);
    });
  }

  /* -------------------------------------------------------------- leave */

  async listLeaveRequests(
    organizationId: string,
    query: ListLeaveRequestsDto,
  ) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      if (query.employeeId) {
        await this.findEmployeeInOrg(tx, organizationId, query.employeeId);
      }
      const rows = await tx.leaveRequest.findMany({
        where: {
          organizationId,
          ...(query.status ? { status: query.status } : {}),
          ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        },
        include: EMPLOYEE_NAME_INCLUDE,
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
      });
      return rows.map((r) => leaveRequestView(r as never));
    });
  }

  async createLeaveRequest(auth: AuthContext, dto: CreateLeaveRequestDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const employee = await this.findEmployeeInOrg(tx, 
        auth.organizationId,
        dto.employeeId,
      );
      if (employee.archivedAt) {
        throw new BadRequestException('Employee is archived.');
      }
      const startDate = utcDateOnly(dto.startDate);
      const endDate = utcDateOnly(dto.endDate);
      if (endDate < startDate) {
        throw new BadRequestException('endDate must be on or after startDate.');
      }
      if (endDate.getTime() - startDate.getTime() > 366 * 86_400_000) {
        throw new BadRequestException('Leave range cannot exceed 366 days.');
      }
      const overlap = await tx.leaveRequest.findFirst({
        where: {
          organizationId: auth.organizationId,
          employeeId: dto.employeeId,
          status: { in: ['PENDING', 'APPROVED'] },
          startDate: { lte: endDate },
          endDate: { gte: startDate },
        },
        select: { id: true },
      });
      if (overlap) {
        throw new ConflictException(
          'A pending or approved leave request already overlaps this period.',
        );
      }
      const row = await tx.leaveRequest.create({
        data: {
          organizationId: auth.organizationId,
          employeeId: dto.employeeId,
          type: dto.type ?? 'ANNUAL',
          startDate,
          endDate,
          reason: dto.reason ?? null,
        },
        include: EMPLOYEE_NAME_INCLUDE,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'leave.create',
        'leaveRequest',
        row.id,
        {
          employeeId: dto.employeeId,
          type: row.type,
          startDate: isoDate(startDate),
          endDate: isoDate(endDate),
        },
        tx,
      );
      return leaveRequestView(row as never);
    });
  }

  private async decideLeaveRequest(
    auth: AuthContext,
    id: string,
    decision: 'APPROVED' | 'REJECTED',
  ) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await tx.leaveRequest.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Leave request not found.');
      if (existing.status !== 'PENDING') {
        throw new ConflictException(
          `Leave request is already ${existing.status.toLowerCase()}.`,
        );
      }
      const row = await tx.leaveRequest.update({
        where: { id },
        data: { status: decision, decidedById: auth.userId },
        include: EMPLOYEE_NAME_INCLUDE,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        decision === 'APPROVED' ? 'leave.approve' : 'leave.reject',
        'leaveRequest',
        id,
        { employeeId: existing.employeeId, type: existing.type },
        tx,
      );
      return leaveRequestView(row as never);
    });
  }

  approveLeaveRequest(auth: AuthContext, id: string) {
    return this.decideLeaveRequest(auth, id, 'APPROVED');
  }

  rejectLeaveRequest(auth: AuthContext, id: string) {
    return this.decideLeaveRequest(auth, id, 'REJECTED');
  }

  /* ------------------------------------------------------------ payroll */

  async listPayrollRuns(organizationId: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const rows = await tx.payrollRun.findMany({
        where: { organizationId },
        orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }],
      });
      return rows.map((r) => payrollRunView(r as never));
    });
  }

  private async findPayrollRunInOrg(tx: TenantTx, organizationId: string, id: string) {
    const run = await tx.payrollRun.findFirst({
      where: { id, organizationId },
      include: { payslips: { orderBy: { employeeName: 'asc' } } },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    return run;
  }

  async getPayrollRun(organizationId: string, id: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      return payrollRunView(
        (await this.findPayrollRunInOrg(tx, organizationId, id)) as never,
      );
    });
  }

  /**
   * Create the period's payroll run, or recompute it while DRAFT
   * (payslips replaced atomically). FINALIZED periods answer 409.
   */
  async createPayrollRun(auth: AuthContext, dto: CreatePayrollRunDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const { periodYear, periodMonth } = dto;
      const periodStart = new Date(Date.UTC(periodYear, periodMonth - 1, 1));
      const periodEnd = new Date(Date.UTC(periodYear, periodMonth, 0));
      const nextMonth = new Date(Date.UTC(periodYear, periodMonth, 1));

      const existing = await tx.payrollRun.findFirst({
        where: {
          organizationId: auth.organizationId,
          periodYear,
          periodMonth,
        },
      });
      if (existing?.status === 'FINALIZED') {
        throw new ConflictException(
          'Payroll for this period is finalized and cannot be recomputed.',
        );
      }

      const [employees, absences, unpaidLeaves] = await Promise.all([
        tx.employee.findMany({
          where: {
            organizationId: auth.organizationId,
            archivedAt: null,
            hireDate: { lte: periodEnd },
            OR: [{ endDate: null }, { endDate: { gte: periodStart } }],
          },
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        }),
        tx.attendance.findMany({
          where: {
            organizationId: auth.organizationId,
            status: 'ABSENT',
            date: { gte: periodStart, lt: nextMonth },
          },
          select: { employeeId: true, date: true },
        }),
        tx.leaveRequest.findMany({
          where: {
            organizationId: auth.organizationId,
            type: 'UNPAID',
            status: 'APPROVED',
            startDate: { lte: periodEnd },
            endDate: { gte: periodStart },
          },
          select: { employeeId: true, startDate: true, endDate: true },
        }),
      ]);

      // Unpaid days per employee, deduped by calendar date so an ABSENT
      // mark inside an approved unpaid leave is never counted twice.
      const unpaidDates = new Map<string, Set<string>>();
      const addDates = (employeeId: string, dates: string[]) => {
        let set = unpaidDates.get(employeeId);
        if (!set) {
          set = new Set();
          unpaidDates.set(employeeId, set);
        }
        for (const date of dates) set.add(date);
      };
      for (const absence of absences) {
        const day = isoDate(absence.date);
        if (day) addDates(absence.employeeId, [day]);
      }
      for (const leave of unpaidLeaves) {
        addDates(
          leave.employeeId,
          unpaidLeaveDatesInMonth(
            new Date(leave.startDate),
            new Date(leave.endDate),
            periodYear,
            periodMonth,
          ),
        );
      }

      let totalGrossCents = 0;
      let totalNetCents = 0;
      let totalWithheldCents = 0;
      const payslipRows = employees.map((employee) => {
        const absentDays = unpaidDates.get(employee.id)?.size ?? 0;
        const breakdown = computePayroll({
          baseSalaryCents: cents(employee.baseSalary),
          absentDays,
          dependents: employee.dependents ?? 0,
        });
        totalGrossCents += breakdown.grossCents;
        totalNetCents += breakdown.netCents;
        totalWithheldCents +=
          breakdown.cnssCents + breakdown.amoCents + breakdown.irCents;
        return {
          employeeId: employee.id,
          employeeName: `${employee.firstName} ${employee.lastName}`,
          position: employee.position,
          baseSalary: centsString(breakdown.baseSalaryCents),
          workedDays: breakdown.workedDays,
          absentDays: breakdown.absentDays,
          gross: centsString(breakdown.grossCents),
          cnss: centsString(breakdown.cnssCents),
          amo: centsString(breakdown.amoCents),
          ir: centsString(breakdown.irCents),
          net: centsString(breakdown.netCents),
          breakdown: breakdown as unknown as Record<string, unknown>,
        };
      });

      const totals = {
        totalGross: centsString(totalGrossCents),
        totalNet: centsString(totalNetCents),
        totalWithheld: centsString(totalWithheldCents),
      };

      let run;
      try {
        run = await (async () => {
          let runRow;
          if (existing) {
            await tx.payslip.deleteMany({ where: { payrollRunId: existing.id } });
            runRow = await tx.payrollRun.update({
              where: { id: existing.id },
              data: totals,
            });
          } else {
            runRow = await tx.payrollRun.create({
              data: {
                organizationId: auth.organizationId,
                periodYear,
                periodMonth,
                createdById: auth.userId,
                ...totals,
              },
            });
          }
          if (payslipRows.length > 0) {
            await tx.payslip.createMany({
              data: payslipRows.map((row) => ({
                ...row,
                payrollRunId: runRow.id,
                breakdown: row.breakdown as never,
              })),
            });
          }
          return tx.payrollRun.findFirst({
            where: { id: runRow.id, organizationId: auth.organizationId },
            include: { payslips: { orderBy: { employeeName: 'asc' } } },
          });
        })();
      } catch (error) {
        // Concurrent create for the same period hit the unique constraint.
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'Payroll for this period already exists; retry to recompute the draft.',
          );
        }
        throw error;
      }
      if (!run) throw new NotFoundException('Payroll run not found.');

      await this.audit.recordFor(
        auth,
        auth.organizationId,
        existing ? 'payroll.recompute' : 'payroll.create',
        'payrollRun',
        run.id,
        {
          periodYear,
          periodMonth,
          employees: payslipRows.length,
          totalGross: totals.totalGross,
          totalNet: totals.totalNet,
          totalWithheld: totals.totalWithheld,
        },
        tx,
      );
      return payrollRunView(run as never);
    }, { timeout: 55_000 });
  }

  /** Finalize a DRAFT run (immutable afterwards). Idempotent. */
  async finalizePayrollRun(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findPayrollRunInOrg(tx, auth.organizationId, id);
      if (existing.status === 'FINALIZED') {
        return payrollRunView(existing as never);
      }
      const { count } = await tx.payrollRun.updateMany({
        where: { id, organizationId: auth.organizationId, status: 'DRAFT' },
        data: { status: 'FINALIZED', finalizedAt: new Date() },
      });
      const run = await this.findPayrollRunInOrg(tx, auth.organizationId, id);
      if (count > 0) {
        await this.audit.recordFor(
          auth,
          auth.organizationId,
          'payroll.finalize',
          'payrollRun',
          id,
          {
            periodYear: run.periodYear,
            periodMonth: run.periodMonth,
            totalNet: moneyString(run.totalNet),
          },
          tx,
        );
      }
      return payrollRunView(run as never);
    });
  }

  async payslipPdf(
    auth: AuthContext,
    payslipId: string,
    locale: 'fr' | 'en',
  ): Promise<{ buffer: Buffer; filename: string }> {
    // Scoped reads only; the PDF render below runs outside the
    // transaction so it never holds a pooled connection.
    const { payslip, organization } =
      await this.prisma.withOrganization(auth.organizationId, async (tx) => {
        const payslip = await tx.payslip.findFirst({
          where: {
            id: payslipId,
            payrollRun: { organizationId: auth.organizationId },
          },
          include: {
            payrollRun: {
              select: { periodYear: true, periodMonth: true, status: true },
            },
          },
        });
        if (!payslip) throw new NotFoundException('Payslip not found.');
        const organization = await tx.organization.findUnique({
          where: { id: auth.organizationId },
          select: {
            name: true,
            legalName: true,
            address: true,
            phone: true,
            ice: true,
            taxId: true,
            rc: true,
          },
        });
        return { payslip, organization };
      });
    const buffer = await generatePayslipPdf(
      {
        periodYear: payslip.payrollRun.periodYear,
        periodMonth: payslip.payrollRun.periodMonth,
        status: payslip.payrollRun.status,
        employeeName: payslip.employeeName,
        position: payslip.position,
        baseSalary: moneyString(payslip.baseSalary),
        workedDays: payslip.workedDays,
        absentDays: payslip.absentDays,
        gross: moneyString(payslip.gross),
        cnss: moneyString(payslip.cnss),
        amo: moneyString(payslip.amo),
        ir: moneyString(payslip.ir),
        net: moneyString(payslip.net),
        breakdown:
          payslip.breakdown && typeof payslip.breakdown === 'object'
            ? (payslip.breakdown as Record<string, unknown>)
            : null,
        organization: organization ?? {},
      },
      locale,
    );
    // After the scoped reads committed: recordFor self-scopes.
    await this.audit.recordFor(
      auth,
      auth.organizationId,
      'payroll.payslip-pdf',
      'payslip',
      payslip.id,
      { employeeId: payslip.employeeId, locale },
    );
    const period = `${payslip.payrollRun.periodYear}-${String(
      payslip.payrollRun.periodMonth,
    ).padStart(2, '0')}`;
    return {
      buffer,
      filename: safeFilename(
        `payslip-${period}-${payslip.employeeName}.pdf`,
        `payslip-${period}.pdf`,
      ),
    };
  }

  /* ---------------------------------------------------------- documents */

  async listDocuments(organizationId: string, employeeId: string) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      await this.findEmployeeInOrg(tx, organizationId, employeeId);
      const rows = await tx.employeeDocument.findMany({
        where: { organizationId, employeeId },
        select: {
          id: true,
          organizationId: true,
          employeeId: true,
          name: true,
          mimeType: true,
          sizeBytes: true,
          uploadedById: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((r) => documentView(r as never));
    });
  }

  async uploadDocument(
    auth: AuthContext,
    employeeId: string,
    dto: UploadDocumentDto,
  ) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      await this.findEmployeeInOrg(tx, auth.organizationId, employeeId);
      // Strict base64 (Buffer.from alone silently ignores bad characters).
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dto.dataBase64) || dto.dataBase64.length % 4 !== 0) {
        throw new BadRequestException('dataBase64 is not valid base64.');
      }
      const data = Buffer.from(dto.dataBase64, 'base64');
      if (data.length === 0 || data.length > MAX_DOCUMENT_BYTES) {
        throw new BadRequestException(
          `Document must be between 1 byte and ${MAX_DOCUMENT_BYTES} bytes (2 MB).`,
        );
      }
      assertDocumentContent(dto.mimeType, data);
      const row = await new DbBlobDocumentStorage(tx).put({
        organizationId: auth.organizationId,
        employeeId,
        name: dto.name,
        mimeType: dto.mimeType,
        data,
        uploadedById: auth.userId,
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'document.upload',
        'employeeDocument',
        row.id as string,
        { employeeId, name: dto.name, mimeType: dto.mimeType, sizeBytes: data.length },
        tx,
      );
      return documentView(row);
    });
  }

  async downloadDocument(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const row = await new DbBlobDocumentStorage(tx).get(auth.organizationId, id);
      if (!row) throw new NotFoundException('Document not found.');
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'document.download',
        'employeeDocument',
        id,
        { employeeId: row.employeeId, name: row.name },
        tx,
      );
      return {
        buffer: row.data,
        mimeType: String(row.mimeType),
        filename: safeFilename(String(row.name), 'document'),
      };
    });
  }

  async deleteDocument(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await new DbBlobDocumentStorage(tx).get(auth.organizationId, id);
      if (!existing) throw new NotFoundException('Document not found.');
      await new DbBlobDocumentStorage(tx).remove(auth.organizationId, id);
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'document.delete',
        'employeeDocument',
        id,
        { employeeId: existing.employeeId, name: existing.name },
        tx,
      );
      return { ...documentView(existing), deleted: true };
    });
  }
}
