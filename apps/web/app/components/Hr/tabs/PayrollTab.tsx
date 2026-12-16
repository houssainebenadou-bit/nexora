/** Hr section panel (split from Hr.tsx); receives the
 * useHr return value as `s` and renders verbatim JSX. */
import { FileText } from "lucide-react";
import { formatMoney } from "../../../lib/format";
import { Badge, EmptyState, Field, Panel } from "../../ui";
import type { useHr } from "../useHr";

export default function PayrollTab({ s }: { s: ReturnType<typeof useHr> }) {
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
    </>
  );
}
