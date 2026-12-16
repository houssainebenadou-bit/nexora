/** Hr section panel (split from Hr.tsx); receives the
 * useHr return value as `s` and renders verbatim JSX. */
import { formatDate } from "../../../lib/format";
import { Badge, EmptyState, Field, Panel } from "../../ui";
import { type HrDict } from "../model";
import type { useHr } from "../useHr";

export default function LeaveTab({ s }: { s: ReturnType<typeof useHr> }) {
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
    </>
  );
}
