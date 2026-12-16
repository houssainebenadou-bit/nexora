/** Hr: local types, constants and helpers (split from Hr.tsx). */
import { api } from "../../lib/api";
import type { Locale } from "../../lib/i18n";

export interface HrDict {
  title: string;
  subtitle: string;
  viewerNotice: string;
  memberNotice: string;
  loadError: string;
  selectEmployee: string;
  tabs: {
    employees: string;
    attendance: string;
    leave: string;
    payroll: string;
    documents: string;
  };
  employeesTitle: string;
  newEmployee: string;
  editEmployee: string;
  employeeCreated: string;
  employeeUpdated: string;
  employeeArchived: string;
  employeeRestored: string;
  confirmArchiveEmployee: string;
  showArchived: string;
  searchPlaceholder: string;
  emptyEmployees: string;
  firstName: string;
  lastName: string;
  position: string;
  department: string;
  contractType: string;
  contractTypes: { CDI: string; CDD: string; STAGE: string; FREELANCE: string };
  hireDate: string;
  endDate: string;
  baseSalary: string;
  dependents: string;
  cin: string;
  archived: string;
  active: string;
  attendanceTitle: string;
  attendanceMonth: string;
  attendanceDate: string;
  markAttendance: string;
  attendanceSaved: string;
  attendanceEmpty: string;
  employee: string;
  note: string;
  attendanceStatuses: {
    PRESENT: string;
    ABSENT: string;
    LEAVE: string;
    SICK: string;
  };
  leaveTitle: string;
  newLeaveRequest: string;
  leaveType: string;
  leaveTypes: { ANNUAL: string; SICK: string; UNPAID: string; OTHER: string };
  startDate: string;
  reason: string;
  approve: string;
  reject: string;
  leaveCreated: string;
  leaveApproved: string;
  leaveRejected: string;
  leaveEmpty: string;
  leaveStatuses: { PENDING: string; APPROVED: string; REJECTED: string };
  payrollTitle: string;
  periodYear: string;
  periodMonth: string;
  createRun: string;
  finalizeRun: string;
  confirmFinalize: string;
  runSaved: string;
  runFinalized: string;
  payrollEmpty: string;
  period: string;
  gross: string;
  cnss: string;
  amo: string;
  ir: string;
  net: string;
  totalGross: string;
  totalNet: string;
  totalWithheld: string;
  workedDays: string;
  absentDays: string;
  payslips: string;
  payslipPdf: string;
  draft: string;
  finalized: string;
  selectRunHint: string;
  documentsTitle: string;
  uploadDocument: string;
  documentsEmpty: string;
  documentUploaded: string;
  documentDeleted: string;
  confirmDeleteDocument: string;
  size: string;
  fileTooLarge: string;
  fileTypeNotAllowed: string;
}

export interface Employee {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  cin: string | null;
  position: string;
  department: string | null;
  contractType: keyof HrDict["contractTypes"];
  hireDate: string | null;
  endDate: string | null;
  baseSalary: string;
  dependents: number;
  archivedAt: string | null;
}

export interface AttendanceRow {
  id: string;
  employeeId: string;
  employeeName: string | null;
  date: string | null;
  status: keyof HrDict["attendanceStatuses"];
  note: string | null;
}

export interface LeaveRow {
  id: string;
  employeeId: string;
  employeeName: string | null;
  type: keyof HrDict["leaveTypes"];
  startDate: string | null;
  endDate: string | null;
  status: keyof HrDict["leaveStatuses"];
  reason: string | null;
}

export interface Payslip {
  id: string;
  employeeId: string;
  employeeName: string;
  position: string;
  baseSalary: string;
  workedDays: number;
  absentDays: number;
  gross: string;
  cnss: string;
  amo: string;
  ir: string;
  net: string;
}

export interface PayrollRun {
  id: string;
  periodYear: number;
  periodMonth: number;
  status: "DRAFT" | "FINALIZED";
  totalGross: string;
  totalNet: string;
  totalWithheld: string;
  payslips?: Payslip[];
}

export interface EmployeeDocumentMeta {
  id: string;
  employeeId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface EmployeeInput {
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  cin?: string | null;
  position: string;
  department?: string | null;
  contractType: string;
  hireDate: string;
  endDate?: string | null;
  baseSalary: number;
  dependents: number;
}

/** Methods the coordinator adds to lib/api.ts (see header comment). */
export interface HrApi {
  employees(includeArchived?: boolean): Promise<Employee[]>;
  createEmployee(input: EmployeeInput): Promise<Employee>;
  updateEmployee(id: string, input: Partial<EmployeeInput>): Promise<Employee>;
  archiveEmployee(id: string): Promise<Employee>;
  restoreEmployee(id: string): Promise<Employee>;
  attendance(year: number, month: number): Promise<AttendanceRow[]>;
  upsertAttendance(input: {
    employeeId: string;
    date: string;
    status: string;
    note?: string | null;
  }): Promise<AttendanceRow>;
  leaveRequests(): Promise<LeaveRow[]>;
  createLeaveRequest(input: {
    employeeId: string;
    type: string;
    startDate: string;
    endDate: string;
    reason?: string;
  }): Promise<LeaveRow>;
  approveLeaveRequest(id: string): Promise<LeaveRow>;
  rejectLeaveRequest(id: string): Promise<LeaveRow>;
  payrollRuns(): Promise<PayrollRun[]>;
  createPayrollRun(input: {
    periodYear: number;
    periodMonth: number;
  }): Promise<PayrollRun>;
  payrollRun(id: string): Promise<PayrollRun>;
  finalizePayrollRun(id: string): Promise<PayrollRun>;
  payslipPdf(id: string, locale: Locale): Promise<Blob>;
  employeeDocuments(employeeId: string): Promise<EmployeeDocumentMeta[]>;
  uploadEmployeeDocument(
    employeeId: string,
    input: { name: string; mimeType: string; dataBase64: string },
  ): Promise<EmployeeDocumentMeta>;
  downloadEmployeeDocument(id: string): Promise<Blob>;
  deleteEmployeeDocument(id: string): Promise<unknown>;
}

export const hrApi = api as unknown as HrApi;

export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const DOCUMENT_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg"];

export type Tab = keyof HrDict["tabs"];

export interface EmployeeForm {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  cin: string;
  position: string;
  department: string;
  contractType: string;
  hireDate: string;
  endDate: string;
  baseSalary: string;
  dependents: string;
}

export const EMPTY_EMPLOYEE_FORM: EmployeeForm = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  cin: "",
  position: "",
  department: "",
  contractType: "CDI",
  hireDate: "",
  endDate: "",
  baseSalary: "",
  dependents: "0",
};

export function currentMonthValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function todayValue(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
