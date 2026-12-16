/** Hr state, data loading and handlers (split from Hr.tsx).
 * The component and its section panels consume this hook's return
 * value; behaviour is unchanged from the original single file. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { canManage, errorMessage } from "../../lib/api";
import { downloadBlob } from "../../lib/csv";
import { type SectionProps } from "../ui";
import { type HrDict, type Employee, type AttendanceRow, type LeaveRow, type Payslip, type PayrollRun, type EmployeeDocumentMeta, type EmployeeInput, hrApi, MAX_DOCUMENT_BYTES, DOCUMENT_MIME_TYPES, type Tab, type EmployeeForm, EMPTY_EMPLOYEE_FORM, currentMonthValue, todayValue, fileToBase64 } from "./model";

export function useHr(props: SectionProps) {
  const { d, locale, role, notify } = props;
  const h = (d as unknown as { hr: HrDict }).hr;
  const write = canManage(role); // ADMIN/OWNER only (hr:read/hr:manage)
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
  return {
    d,
    locale,
    role,
    notify,
    h,
    write,
    manage,
    tab,
    setTab,
    loading,
    setLoading,
    error,
    setError,
    employees,
    setEmployees,
    search,
    setSearch,
    showArchived,
    setShowArchived,
    employeeFormOpen,
    setEmployeeFormOpen,
    editing,
    setEditing,
    employeeForm,
    setEmployeeForm,
    saving,
    setSaving,
    attendanceMonth,
    setAttendanceMonth,
    attendance,
    setAttendance,
    markEmployeeId,
    setMarkEmployeeId,
    markDate,
    setMarkDate,
    markStatus,
    setMarkStatus,
    markNote,
    setMarkNote,
    leaveRequests,
    setLeaveRequests,
    leaveEmployeeId,
    setLeaveEmployeeId,
    leaveType,
    setLeaveType,
    leaveStart,
    setLeaveStart,
    leaveEnd,
    setLeaveEnd,
    leaveReason,
    setLeaveReason,
    now,
    periodYear,
    setPeriodYear,
    periodMonth,
    setPeriodMonth,
    runs,
    setRuns,
    selectedRun,
    setSelectedRun,
    documentEmployeeId,
    setDocumentEmployeeId,
    documents,
    setDocuments,
    activeEmployees,
    visibleEmployees,
    loadAttendance,
    load,
    employeeOptions,
    submitEmployee,
    openEditEmployee,
    archiveEmployee,
    restoreEmployee,
    submitAttendance,
    submitLeave,
    decideLeave,
    submitPayrollRun,
    openRun,
    finalizeRun,
    downloadPayslip,
    uploadDocument,
    downloadDocument,
    deleteDocument,
    tabs,
  };
}
