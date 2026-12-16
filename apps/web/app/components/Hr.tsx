"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Archive,
  CalendarCheck,
  FileText,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { api, canManage, canWrite, errorMessage } from "../lib/api";
import { downloadBlob } from "../lib/csv";
import { formatDate, formatMoney } from "../lib/format";
import type { Locale } from "../lib/i18n";
import {
  Badge,
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Panel,
  type SectionProps,
} from "./ui";

/**
 * HR section: employees, attendance, leave, payroll (CNSS/AMO/IR) and
 * employee documents.
 *
 * INTEGRATION (coordinator):
 * - i18n: add the `hr` dictionary below to fr/en in lib/i18n.ts.
 * - api client: add the HrApi methods to lib/api.ts (request/requestBlob
 *   against /hr/* — endpoint mapping in the handoff report).
 * - nav/page: register the section; hide it for VIEWER (hr:read is
 *   MEMBER+, salary data is never shown to viewers).
 */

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

interface Employee {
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

interface AttendanceRow {
  id: string;
  employeeId: string;
  employeeName: string | null;
  date: string | null;
  status: keyof HrDict["attendanceStatuses"];
  note: string | null;
}

interface LeaveRow {
  id: string;
  employeeId: string;
  employeeName: string | null;
  type: keyof HrDict["leaveTypes"];
  startDate: string | null;
  endDate: string | null;
  status: keyof HrDict["leaveStatuses"];
  reason: string | null;
}

interface Payslip {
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

interface PayrollRun {
  id: string;
  periodYear: number;
  periodMonth: number;
  status: "DRAFT" | "FINALIZED";
  totalGross: string;
  totalNet: string;
  totalWithheld: string;
  payslips?: Payslip[];
}

interface EmployeeDocumentMeta {
  id: string;
  employeeId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

interface EmployeeInput {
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
interface HrApi {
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

const hrApi = api as unknown as HrApi;

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const DOCUMENT_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg"];

type Tab = keyof HrDict["tabs"];

interface EmployeeForm {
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

const EMPTY_EMPLOYEE_FORM: EmployeeForm = {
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

function currentMonthValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function todayValue(): string {
  return new Date().toISOString().slice(0, 10);
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export default function Hr(props: SectionProps) {
  const { d, locale, role, notify } = props;
  const h = (d as unknown as { hr: HrDict }).hr;
  const write = canWrite(role); // MEMBER+ (hr:read)
  const manage = canManage(role); // ADMIN+ (hr:manage)

  const [tab, setTab] = useState<Tab>("employees");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [employeeFormOpen, setEmployeeFormOpen] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [employeeForm, setEmployeeForm] = useState<EmployeeForm>(EMPTY_EMPLOYEE_FORM);
  const [saving, setSaving] = useState(false);

  const [attendanceMonth, setAttendanceMonth] = useState(currentMonthValue());
  const [attendance, setAttendance] = useState<AttendanceRow[]>([]);
  const [markEmployeeId, setMarkEmployeeId] = useState("");
  const [markDate, setMarkDate] = useState(todayValue());
  const [markStatus, setMarkStatus] = useState("PRESENT");
  const [markNote, setMarkNote] = useState("");

  const [leaveRequests, setLeaveRequests] = useState<LeaveRow[]>([]);
  const [leaveEmployeeId, setLeaveEmployeeId] = useState("");
  const [leaveType, setLeaveType] = useState("ANNUAL");
  const [leaveStart, setLeaveStart] = useState(todayValue());
  const [leaveEnd, setLeaveEnd] = useState(todayValue());
  const [leaveReason, setLeaveReason] = useState("");

  const now = new Date();
  const [periodYear, setPeriodYear] = useState(String(now.getFullYear()));
  const [periodMonth, setPeriodMonth] = useState(String(now.getMonth() + 1));
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [selectedRun, setSelectedRun] = useState<PayrollRun | null>(null);

  const [documentEmployeeId, setDocumentEmployeeId] = useState("");
  const [documents, setDocuments] = useState<EmployeeDocumentMeta[]>([]);

  const activeEmployees = useMemo(
    () => employees.filter((e) => !e.archivedAt),
    [employees],
  );
  const visibleEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter(
      (e) =>
        (showArchived || !e.archivedAt) &&
        (!q ||
          `${e.fullName} ${e.position} ${e.email ?? ""}`.toLowerCase().includes(q)),
    );
  }, [employees, search, showArchived]);

  const loadAttendance = useCallback(
    async (monthValue: string) => {
      const [year, month] = monthValue.split("-").map(Number);
      if (!year || !month) return;
      setAttendance(await hrApi.attendance(year, month));
    },
    [],
  );

  const load = useCallback(async () => {
    if (!write) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [emps, leaves, payrollRuns] = await Promise.all([
        hrApi.employees(true),
        hrApi.leaveRequests(),
        hrApi.payrollRuns(),
      ]);
      setEmployees(emps);
      setLeaveRequests(leaves);
      setRuns(payrollRuns);
      await loadAttendance(attendanceMonth);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [write]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!documentEmployeeId) {
      setDocuments([]);
      return;
    }
    hrApi
      .employeeDocuments(documentEmployeeId)
      .then(setDocuments)
      .catch((err) => setError(errorMessage(err, d)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentEmployeeId]);

  if (!write) {
    return (
      <div className="stack">
        <div className="banner banner-info">{h.viewerNotice}</div>
      </div>
    );
  }

  function employeeOptions() {
    return activeEmployees.map((e) => (
      <option key={e.id} value={e.id}>
        {e.fullName} — {e.position}
      </option>
    ));
  }

  async function submitEmployee(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    const input: EmployeeInput = {
      firstName: employeeForm.firstName.trim(),
      lastName: employeeForm.lastName.trim(),
      email: employeeForm.email.trim() || null,
      phone: employeeForm.phone.trim() || null,
      cin: employeeForm.cin.trim() || null,
      position: employeeForm.position.trim(),
      department: employeeForm.department.trim() || null,
      contractType: employeeForm.contractType,
      hireDate: employeeForm.hireDate,
      endDate: employeeForm.endDate || null,
      baseSalary: Number(employeeForm.baseSalary),
      dependents: Number(employeeForm.dependents) || 0,
    };
    try {
      if (editing) {
        await hrApi.updateEmployee(editing.id, input);
        notify(h.employeeUpdated);
      } else {
        await hrApi.createEmployee(input);
        notify(h.employeeCreated);
      }
      setEmployeeFormOpen(false);
      setEditing(null);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  function openEditEmployee(emp: Employee) {
    setEditing(emp);
    setEmployeeForm({
      firstName: emp.firstName,
      lastName: emp.lastName,
      email: emp.email ?? "",
      phone: emp.phone ?? "",
      cin: emp.cin ?? "",
      position: emp.position,
      department: emp.department ?? "",
      contractType: emp.contractType,
      hireDate: emp.hireDate ?? "",
      endDate: emp.endDate ?? "",
      baseSalary: emp.baseSalary,
      dependents: String(emp.dependents),
    });
    setEmployeeFormOpen(true);
  }

  async function archiveEmployee(emp: Employee) {
    if (!window.confirm(h.confirmArchiveEmployee)) return;
    try {
      await hrApi.archiveEmployee(emp.id);
      notify(h.employeeArchived);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function restoreEmployee(emp: Employee) {
    try {
      await hrApi.restoreEmployee(emp.id);
      notify(h.employeeRestored);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function submitAttendance(e: FormEvent) {
    e.preventDefault();
    try {
      await hrApi.upsertAttendance({
        employeeId: markEmployeeId,
        date: markDate,
        status: markStatus,
        note: markNote.trim() || null,
      });
      notify(h.attendanceSaved);
      setMarkNote("");
      await loadAttendance(attendanceMonth);
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function submitLeave(e: FormEvent) {
    e.preventDefault();
    try {
      await hrApi.createLeaveRequest({
        employeeId: leaveEmployeeId,
        type: leaveType,
        startDate: leaveStart,
        endDate: leaveEnd,
        reason: leaveReason.trim() || undefined,
      });
      notify(h.leaveCreated);
      setLeaveReason("");
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function decideLeave(row: LeaveRow, approve: boolean) {
    try {
      if (approve) {
        await hrApi.approveLeaveRequest(row.id);
        notify(h.leaveApproved);
      } else {
        await hrApi.rejectLeaveRequest(row.id);
        notify(h.leaveRejected);
      }
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function submitPayrollRun(e: FormEvent) {
    e.preventDefault();
    try {
      const run = await hrApi.createPayrollRun({
        periodYear: Number(periodYear),
        periodMonth: Number(periodMonth),
      });
      setSelectedRun(run);
      notify(h.runSaved);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function openRun(run: PayrollRun) {
    try {
      setSelectedRun(await hrApi.payrollRun(run.id));
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function finalizeRun(run: PayrollRun) {
    if (!window.confirm(h.confirmFinalize)) return;
    try {
      setSelectedRun(await hrApi.finalizePayrollRun(run.id));
      notify(h.runFinalized);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function downloadPayslip(slip: Payslip) {
    try {
      const blob = await hrApi.payslipPdf(slip.id, locale);
      downloadBlob(`payslip-${slip.employeeName}.pdf`, blob);
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function uploadDocument(file: File) {
    if (!DOCUMENT_MIME_TYPES.includes(file.type)) {
      setError(h.fileTypeNotAllowed);
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setError(h.fileTooLarge);
      return;
    }
    try {
      await hrApi.uploadEmployeeDocument(documentEmployeeId, {
        name: file.name,
        mimeType: file.type,
        dataBase64: await fileToBase64(file),
      });
      notify(h.documentUploaded);
      setDocuments(await hrApi.employeeDocuments(documentEmployeeId));
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function downloadDocument(doc: EmployeeDocumentMeta) {
    try {
      downloadBlob(doc.name, await hrApi.downloadEmployeeDocument(doc.id));
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function deleteDocument(doc: EmployeeDocumentMeta) {
    if (!window.confirm(h.confirmDeleteDocument)) return;
    try {
      await hrApi.deleteEmployeeDocument(doc.id);
      notify(h.documentDeleted);
      setDocuments(await hrApi.employeeDocuments(documentEmployeeId));
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  const tabs: Tab[] = ["employees", "attendance", "leave", "payroll", "documents"];

  return (
    <div className="stack">
      {!manage ? <div className="banner banner-info">{h.memberNotice}</div> : null}
      {error ? (
        <ErrorBanner
          message={`${h.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}

      <div className="chip-row" role="tablist" aria-label={h.title}>
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`chip${tab === t ? " chip-static" : ""}`}
            onClick={() => setTab(t)}
          >
            {h.tabs[t]}
          </button>
        ))}
      </div>

      {loading && employees.length === 0 ? (
        <Loading label={d.common.loading} />
      ) : null}

      {tab === "employees" ? (
        <Panel
          title={h.employeesTitle}
          action={
            manage ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setEditing(null);
                  setEmployeeForm(EMPTY_EMPLOYEE_FORM);
                  setEmployeeFormOpen(true);
                }}
              >
                <Plus size={15} aria-hidden /> {h.newEmployee}
              </button>
            ) : undefined
          }
        >
          <div className="filters-row">
            <label className="search-box">
              <Search size={16} aria-hidden />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={h.searchPlaceholder}
                aria-label={d.common.search}
              />
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              {h.showArchived}
            </label>
          </div>

          {employeeFormOpen && manage ? (
            <form className="form-card" onSubmit={submitEmployee}>
              <h3>{editing ? h.editEmployee : h.newEmployee}</h3>
              <div className="form-grid">
                <Field label={h.firstName} required>
                  <input className="input" required value={employeeForm.firstName}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, firstName: e.target.value })} />
                </Field>
                <Field label={h.lastName} required>
                  <input className="input" required value={employeeForm.lastName}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, lastName: e.target.value })} />
                </Field>
                <Field label={h.position} required>
                  <input className="input" required value={employeeForm.position}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, position: e.target.value })} />
                </Field>
                <Field label={h.department} hint={d.common.optional}>
                  <input className="input" value={employeeForm.department}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, department: e.target.value })} />
                </Field>
                <Field label={h.contractType}>
                  <select className="input" value={employeeForm.contractType}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, contractType: e.target.value })}>
                    {(Object.keys(h.contractTypes) as Array<keyof HrDict["contractTypes"]>).map((c) => (
                      <option key={c} value={c}>{h.contractTypes[c]}</option>
                    ))}
                  </select>
                </Field>
                <Field label={h.hireDate} required>
                  <input className="input" type="date" required value={employeeForm.hireDate}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, hireDate: e.target.value })} />
                </Field>
                <Field label={h.endDate} hint={d.common.optional}>
                  <input className="input" type="date" value={employeeForm.endDate}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, endDate: e.target.value })} />
                </Field>
                <Field label={h.baseSalary} required>
                  <input className="input" type="number" min="0" step="0.01" required
                    value={employeeForm.baseSalary}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, baseSalary: e.target.value })} />
                </Field>
                <Field label={h.dependents}>
                  <input className="input" type="number" min="0" max="20" step="1"
                    value={employeeForm.dependents}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, dependents: e.target.value })} />
                </Field>
                <Field label={d.common.email} hint={d.common.optional}>
                  <input className="input" type="email" value={employeeForm.email}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, email: e.target.value })} />
                </Field>
                <Field label={d.common.phone} hint={d.common.optional}>
                  <input className="input" type="tel" value={employeeForm.phone}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, phone: e.target.value })} />
                </Field>
                <Field label={h.cin} hint={d.common.optional}>
                  <input className="input" value={employeeForm.cin}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, cin: e.target.value })} />
                </Field>
              </div>
              <div className="form-actions">
                <button type="button" className="btn btn-ghost"
                  onClick={() => setEmployeeFormOpen(false)} disabled={saving}>
                  {d.common.cancel}
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? d.common.saving : editing ? d.common.save : d.common.create}
                </button>
              </div>
            </form>
          ) : null}

          {visibleEmployees.length === 0 ? (
            <EmptyState message={h.emptyEmployees} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.common.name}</th>
                    <th>{h.position}</th>
                    <th>{h.contractType}</th>
                    <th>{h.hireDate}</th>
                    <th className="num">{h.baseSalary}</th>
                    <th className="num">{h.dependents}</th>
                    <th>{d.common.status}</th>
                    <th className="actions-col">{d.common.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleEmployees.map((emp) => (
                    <tr key={emp.id}>
                      <td>{emp.fullName}</td>
                      <td>{emp.position}{emp.department ? ` · ${emp.department}` : ""}</td>
                      <td>{h.contractTypes[emp.contractType] ?? emp.contractType}</td>
                      <td>{formatDate(locale, emp.hireDate)}</td>
                      <td className="num">{formatMoney(locale, emp.baseSalary)}</td>
                      <td className="num">{emp.dependents}</td>
                      <td>
                        {emp.archivedAt ? (
                          <Badge tone="muted">{h.archived}</Badge>
                        ) : (
                          <Badge tone="green">{h.active}</Badge>
                        )}
                      </td>
                      <td className="actions-col">
                        {manage ? (
                          <div className="row-actions">
                            {!emp.archivedAt ? (
                              <>
                                <button type="button" className="btn btn-ghost btn-small"
                                  onClick={() => openEditEmployee(emp)}
                                  aria-label={`${d.common.edit} — ${emp.fullName}`}>
                                  <Pencil size={14} aria-hidden />
                                </button>
                                <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                                  onClick={() => void archiveEmployee(emp)}
                                  aria-label={`${d.common.archive} — ${emp.fullName}`}>
                                  <Archive size={14} aria-hidden />
                                </button>
                              </>
                            ) : (
                              <button type="button" className="btn btn-ghost btn-small"
                                onClick={() => void restoreEmployee(emp)}
                                aria-label={`${d.common.restore} — ${emp.fullName}`}>
                                <RotateCcw size={14} aria-hidden />
                              </button>
                            )}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : null}

      {tab === "attendance" ? (
        <Panel title={h.attendanceTitle}>
          <div className="filters-row">
            <Field label={h.attendanceMonth}>
              <input
                className="input"
                type="month"
                value={attendanceMonth}
                onChange={(e) => {
                  setAttendanceMonth(e.target.value);
                  loadAttendance(e.target.value).catch((err) =>
                    setError(errorMessage(err, d)),
                  );
                }}
              />
            </Field>
          </div>
          {manage ? (
            <form className="form-card" onSubmit={submitAttendance}>
              <div className="form-grid">
                <Field label={h.employee} required>
                  <select className="input" required value={markEmployeeId}
                    onChange={(e) => setMarkEmployeeId(e.target.value)}>
                    <option value="">{h.selectEmployee}</option>
                    {employeeOptions()}
                  </select>
                </Field>
                <Field label={h.attendanceDate} required>
                  <input className="input" type="date" required value={markDate}
                    onChange={(e) => setMarkDate(e.target.value)} />
                </Field>
                <Field label={d.common.status}>
                  <select className="input" value={markStatus}
                    onChange={(e) => setMarkStatus(e.target.value)}>
                    {(Object.keys(h.attendanceStatuses) as Array<keyof HrDict["attendanceStatuses"]>).map((s) => (
                      <option key={s} value={s}>{h.attendanceStatuses[s]}</option>
                    ))}
                  </select>
                </Field>
                <Field label={h.note} hint={d.common.optional}>
                  <input className="input" value={markNote}
                    onChange={(e) => setMarkNote(e.target.value)} />
                </Field>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary">
                  <CalendarCheck size={15} aria-hidden /> {h.markAttendance}
                </button>
              </div>
            </form>
          ) : null}
          {attendance.length === 0 ? (
            <EmptyState message={h.attendanceEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{h.employee}</th>
                    <th>{d.common.date}</th>
                    <th>{d.common.status}</th>
                    <th>{h.note}</th>
                  </tr>
                </thead>
                <tbody>
                  {attendance.map((row) => (
                    <tr key={row.id}>
                      <td>{row.employeeName ?? "—"}</td>
                      <td>{formatDate(locale, row.date)}</td>
                      <td>
                        <Badge tone={row.status === "ABSENT" ? "red" : row.status === "PRESENT" ? "green" : "amber"}>
                          {h.attendanceStatuses[row.status] ?? row.status}
                        </Badge>
                      </td>
                      <td>{row.note ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : null}

      {tab === "leave" ? (
        <Panel title={h.leaveTitle}>
          <form className="form-card" onSubmit={submitLeave}>
            <h3>{h.newLeaveRequest}</h3>
            <div className="form-grid">
              <Field label={h.employee} required>
                <select className="input" required value={leaveEmployeeId}
                  onChange={(e) => setLeaveEmployeeId(e.target.value)}>
                  <option value="">{h.selectEmployee}</option>
                  {employeeOptions()}
                </select>
              </Field>
              <Field label={h.leaveType}>
                <select className="input" value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value)}>
                  {(Object.keys(h.leaveTypes) as Array<keyof HrDict["leaveTypes"]>).map((t) => (
                    <option key={t} value={t}>{h.leaveTypes[t]}</option>
                  ))}
                </select>
              </Field>
              <Field label={h.startDate} required>
                <input className="input" type="date" required value={leaveStart}
                  onChange={(e) => setLeaveStart(e.target.value)} />
              </Field>
              <Field label={h.endDate} required>
                <input className="input" type="date" required value={leaveEnd}
                  onChange={(e) => setLeaveEnd(e.target.value)} />
              </Field>
              <Field label={h.reason} hint={d.common.optional}>
                <input className="input" value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)} />
              </Field>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary">{d.common.create}</button>
            </div>
          </form>
          {leaveRequests.length === 0 ? (
            <EmptyState message={h.leaveEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{h.employee}</th>
                    <th>{h.leaveType}</th>
                    <th>{h.startDate}</th>
                    <th>{h.endDate}</th>
                    <th>{d.common.status}</th>
                    <th className="actions-col">{d.common.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {leaveRequests.map((row) => (
                    <tr key={row.id}>
                      <td>{row.employeeName ?? "—"}</td>
                      <td>{h.leaveTypes[row.type] ?? row.type}</td>
                      <td>{formatDate(locale, row.startDate)}</td>
                      <td>{formatDate(locale, row.endDate)}</td>
                      <td>
                        <Badge tone={row.status === "APPROVED" ? "green" : row.status === "REJECTED" ? "red" : "amber"}>
                          {h.leaveStatuses[row.status] ?? row.status}
                        </Badge>
                      </td>
                      <td className="actions-col">
                        {manage && row.status === "PENDING" ? (
                          <div className="row-actions">
                            <button type="button" className="btn btn-ghost btn-small"
                              onClick={() => void decideLeave(row, true)}>
                              {h.approve}
                            </button>
                            <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void decideLeave(row, false)}>
                              {h.reject}
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : null}

      {tab === "payroll" ? (
        <Panel title={h.payrollTitle}>
          {manage ? (
            <form className="form-card" onSubmit={submitPayrollRun}>
              <div className="form-grid">
                <Field label={h.periodYear} required>
                  <input className="input" type="number" min="2000" max="2100" required
                    value={periodYear} onChange={(e) => setPeriodYear(e.target.value)} />
                </Field>
                <Field label={h.periodMonth} required>
                  <input className="input" type="number" min="1" max="12" required
                    value={periodMonth} onChange={(e) => setPeriodMonth(e.target.value)} />
                </Field>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary">{h.createRun}</button>
              </div>
            </form>
          ) : null}

          {runs.length === 0 ? (
            <EmptyState message={h.payrollEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{h.period}</th>
                    <th>{d.common.status}</th>
                    <th className="num">{h.totalGross}</th>
                    <th className="num">{h.totalWithheld}</th>
                    <th className="num">{h.totalNet}</th>
                    <th className="actions-col">{d.common.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id} className={selectedRun?.id === run.id ? "row-selected" : undefined}>
                      <td>{run.periodYear}-{String(run.periodMonth).padStart(2, "0")}</td>
                      <td>
                        <Badge tone={run.status === "FINALIZED" ? "green" : "amber"}>
                          {run.status === "FINALIZED" ? h.finalized : h.draft}
                        </Badge>
                      </td>
                      <td className="num">{formatMoney(locale, run.totalGross)}</td>
                      <td className="num">{formatMoney(locale, run.totalWithheld)}</td>
                      <td className="num">{formatMoney(locale, run.totalNet)}</td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button type="button" className="btn btn-ghost btn-small"
                            onClick={() => void openRun(run)}>
                            {h.payslips}
                          </button>
                          {manage && run.status === "DRAFT" ? (
                            <button type="button" className="btn btn-ghost btn-small"
                              onClick={() => void finalizeRun(run)}>
                              {h.finalizeRun}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selectedRun?.payslips ? (
            <>
              <h3 className="sub-heading">
                {h.payslips} — {selectedRun.periodYear}-
                {String(selectedRun.periodMonth).padStart(2, "0")}
              </h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{h.employee}</th>
                      <th className="num">{h.workedDays}</th>
                      <th className="num">{h.absentDays}</th>
                      <th className="num">{h.gross}</th>
                      <th className="num">{h.cnss}</th>
                      <th className="num">{h.amo}</th>
                      <th className="num">{h.ir}</th>
                      <th className="num">{h.net}</th>
                      <th className="actions-col">{d.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRun.payslips.map((slip) => (
                      <tr key={slip.id}>
                        <td>{slip.employeeName}</td>
                        <td className="num">{slip.workedDays}</td>
                        <td className="num">{slip.absentDays}</td>
                        <td className="num">{formatMoney(locale, slip.gross)}</td>
                        <td className="num">{formatMoney(locale, slip.cnss)}</td>
                        <td className="num">{formatMoney(locale, slip.amo)}</td>
                        <td className="num">{formatMoney(locale, slip.ir)}</td>
                        <td className="num">{formatMoney(locale, slip.net)}</td>
                        <td className="actions-col">
                          <button type="button" className="btn btn-ghost btn-small"
                            onClick={() => void downloadPayslip(slip)}
                            aria-label={`${h.payslipPdf} — ${slip.employeeName}`}>
                            <FileText size={14} aria-hidden /> PDF
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : runs.length > 0 ? (
            <p className="muted-text">{h.selectRunHint}</p>
          ) : null}
        </Panel>
      ) : null}

      {tab === "documents" ? (
        <Panel title={h.documentsTitle}>
          <div className="filters-row">
            <Field label={h.employee}>
              <select className="input" value={documentEmployeeId}
                onChange={(e) => setDocumentEmployeeId(e.target.value)}>
                <option value="">{h.selectEmployee}</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.fullName} — {e.position}
                  </option>
                ))}
              </select>
            </Field>
            {manage && documentEmployeeId ? (
              <label className="btn btn-primary file-button">
                <Upload size={15} aria-hidden /> {h.uploadDocument}
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  className="visually-hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void uploadDocument(file);
                    e.target.value = "";
                  }}
                />
              </label>
            ) : null}
          </div>
          {!documentEmployeeId || documents.length === 0 ? (
            <EmptyState message={h.documentsEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.common.name}</th>
                    <th>{h.size}</th>
                    <th>{d.common.date}</th>
                    <th className="actions-col">{d.common.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc) => (
                    <tr key={doc.id}>
                      <td>{doc.name}</td>
                      <td>{Math.max(1, Math.round(doc.sizeBytes / 1024))} Ko</td>
                      <td>{formatDate(locale, doc.createdAt)}</td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button type="button" className="btn btn-ghost btn-small"
                            onClick={() => void downloadDocument(doc)}>
                            {d.common.download}
                          </button>
                          {manage ? (
                            <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void deleteDocument(doc)}
                              aria-label={`${d.common.delete} — ${doc.name}`}>
                              <Trash2 size={14} aria-hidden />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
