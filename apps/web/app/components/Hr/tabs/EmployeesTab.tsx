/** Hr section panel (split from Hr.tsx); receives the
 * useHr return value as `s` and renders verbatim JSX. */
import { Archive, Pencil, Plus, RotateCcw, Search } from "lucide-react";
import { formatDate, formatMoney } from "../../../lib/format";
import { Badge, EmptyState, Field, Panel } from "../../ui";
import { type HrDict, EMPTY_EMPLOYEE_FORM } from "../model";
import type { useHr } from "../useHr";

export default function EmployeesTab({ s }: { s: ReturnType<typeof useHr> }) {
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
    </>
  );
}
