/** Hr section panel (split from Hr.tsx); receives the
 * useHr return value as `s` and renders verbatim JSX. */
import { CalendarCheck } from "lucide-react";
import { errorMessage } from "../../../lib/api";
import { formatDate } from "../../../lib/format";
import { Badge, EmptyState, Field, Panel } from "../../ui";
import { type HrDict } from "../model";
import type { useHr } from "../useHr";

export default function AttendanceTab({ s }: { s: ReturnType<typeof useHr> }) {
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
  return (
    <>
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
    </>
  );
}
