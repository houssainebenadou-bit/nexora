import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  AuthContext,
  CurrentAuth,
  Permission,
  RequirePermission,
} from './common';
import {
  CreateEmployeeDto,
  CreateLeaveRequestDto,
  CreatePayrollRunDto,
  ListAttendanceDto,
  ListEmployeesDto,
  ListLeaveRequestsDto,
  PayslipPdfDto,
  UpdateEmployeeDto,
  UploadDocumentDto,
  UpsertAttendanceDto,
} from './hr.dto';
import { HrService } from './hr.service';

/**
 * HR + payroll + employee documents.
 *
 * RBAC (fail-closed AuthGuard, role from Membership):
 *   hr:read   MEMBER+ — read employees/attendance/leave/payroll,
 *             download payslip PDFs and documents, create a leave
 *             request. VIEWER never sees salary data.
 *   hr:manage ADMIN+  — employee CRUD/archive, attendance marking
 *             (it drives pay deductions), leave decisions, payroll
 *             create/recompute/finalize, document upload/delete.
 *
 * INTEGRATION: 'hr:read' / 'hr:manage' must be added to the Permission
 * union and ROLE_PERMISSIONS matrix in common.ts (hr:read in
 * MEMBER_PERMISSIONS, hr:manage in ADMIN_PERMISSIONS). Until then the
 * casts below keep this file compiling and the guard fails closed
 * (403 for everyone) rather than opening HR data up.
 */
const HR_READ: Permission = 'hr:read';
const HR_MANAGE: Permission = 'hr:manage';

@Controller('hr')
export class HrController {
  constructor(private readonly hr: HrService) {}

  /* ---------------------------------------------------------- employees */

  @RequirePermission(HR_READ)
  @Get('employees')
  listEmployees(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListEmployeesDto,
  ) {
    return this.hr.listEmployees(auth.organizationId, query);
  }

  @RequirePermission(HR_MANAGE)
  @Post('employees')
  createEmployee(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateEmployeeDto,
  ) {
    return this.hr.createEmployee(auth, dto);
  }

  @RequirePermission(HR_READ)
  @Get('employees/:id')
  getEmployee(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.getEmployee(auth.organizationId, id);
  }

  @RequirePermission(HR_MANAGE)
  @Patch('employees/:id')
  updateEmployee(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateEmployeeDto,
  ) {
    return this.hr.updateEmployee(auth, id, dto);
  }

  /** Soft archive. */
  @RequirePermission(HR_MANAGE)
  @Delete('employees/:id')
  archiveEmployee(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.archiveEmployee(auth, id);
  }

  @RequirePermission(HR_MANAGE)
  @HttpCode(200)
  @Post('employees/:id/restore')
  restoreEmployee(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.restoreEmployee(auth, id);
  }

  /* --------------------------------------------------------- attendance */

  @RequirePermission(HR_READ)
  @Get('attendance')
  listAttendance(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListAttendanceDto,
  ) {
    return this.hr.listAttendance(auth.organizationId, query);
  }

  /** Quick mark / correction: upsert per employee+date. ADMIN+ (pay impact). */
  @RequirePermission(HR_MANAGE)
  @Put('attendance')
  upsertAttendance(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: UpsertAttendanceDto,
  ) {
    return this.hr.upsertAttendance(auth, dto);
  }

  /* -------------------------------------------------------------- leave */

  @RequirePermission(HR_READ)
  @Get('leave-requests')
  listLeaveRequests(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListLeaveRequestsDto,
  ) {
    return this.hr.listLeaveRequests(auth.organizationId, query);
  }

  /** Creating a request is MEMBER+; deciding it is ADMIN+. */
  @RequirePermission(HR_READ)
  @Post('leave-requests')
  createLeaveRequest(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateLeaveRequestDto,
  ) {
    return this.hr.createLeaveRequest(auth, dto);
  }

  @RequirePermission(HR_MANAGE)
  @HttpCode(200)
  @Post('leave-requests/:id/approve')
  approveLeaveRequest(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
  ) {
    return this.hr.approveLeaveRequest(auth, id);
  }

  @RequirePermission(HR_MANAGE)
  @HttpCode(200)
  @Post('leave-requests/:id/reject')
  rejectLeaveRequest(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
  ) {
    return this.hr.rejectLeaveRequest(auth, id);
  }

  /* ------------------------------------------------------------ payroll */

  @RequirePermission(HR_READ)
  @Get('payroll-runs')
  listPayrollRuns(@CurrentAuth() auth: AuthContext) {
    return this.hr.listPayrollRuns(auth.organizationId);
  }

  /**
   * Create the period's run; calling again while DRAFT recomputes it.
   * FINALIZED periods answer 409.
   */
  @RequirePermission(HR_MANAGE)
  @Post('payroll-runs')
  createPayrollRun(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreatePayrollRunDto,
  ) {
    return this.hr.createPayrollRun(auth, dto);
  }

  @RequirePermission(HR_READ)
  @Get('payroll-runs/:id')
  getPayrollRun(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.getPayrollRun(auth.organizationId, id);
  }

  @RequirePermission(HR_MANAGE)
  @HttpCode(200)
  @Post('payroll-runs/:id/finalize')
  finalizePayrollRun(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
  ) {
    return this.hr.finalizePayrollRun(auth, id);
  }

  @RequirePermission(HR_READ)
  @Get('payslips/:id/pdf')
  async payslipPdf(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query() query: PayslipPdfDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.hr.payslipPdf(
      auth,
      id,
      query.locale ?? 'fr',
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }

  /* ---------------------------------------------------------- documents */

  @RequirePermission(HR_READ)
  @Get('employees/:id/documents')
  listDocuments(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.listDocuments(auth.organizationId, id);
  }

  /** Base64 JSON upload (2 MB cap, pdf/png/jpg). ADMIN+. */
  @RequirePermission(HR_MANAGE)
  @Post('employees/:id/documents')
  uploadDocument(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UploadDocumentDto,
  ) {
    return this.hr.uploadDocument(auth, id, dto);
  }

  @RequirePermission(HR_READ)
  @Get('documents/:id/download')
  async downloadDocument(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, mimeType, filename } = await this.hr.downloadDocument(
      auth,
      id,
    );
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }

  @RequirePermission(HR_MANAGE)
  @Delete('documents/:id')
  deleteDocument(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.hr.deleteDocument(auth, id);
  }
}
