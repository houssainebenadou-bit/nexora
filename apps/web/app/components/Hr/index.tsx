"use client";

/** Hr section: composition only. State/handlers live in
 * ./useHr, types/helpers in ./model, panels in sibling
 * files. Split from the original Hr.tsx without behaviour
 * change; the default export and props are unchanged. */
import { ErrorBanner, Loading, type SectionProps } from "../ui";
import { useHr } from "./useHr";
import EmployeesTab from "./tabs/EmployeesTab";
import AttendanceTab from "./tabs/AttendanceTab";
import LeaveTab from "./tabs/LeaveTab";
import PayrollTab from "./tabs/PayrollTab";
import DocumentsTab from "./tabs/DocumentsTab";
export type { HrDict } from "./model";

export default function Hr(props: SectionProps) {
  const s = useHr(props);
  const {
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
  } = s;
  if (!write) {
    return (
      <div className="stack">
        <div className="banner banner-info">{h.viewerNotice}</div>
      </div>
    );
  }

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

      <EmployeesTab s={s} />

      <AttendanceTab s={s} />

      <LeaveTab s={s} />

      <PayrollTab s={s} />

      <DocumentsTab s={s} />
    </div>
  );
}
