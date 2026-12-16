/** Hr section panel (split from Hr.tsx); receives the
 * useHr return value as `s` and renders verbatim JSX. */
import { Trash2, Upload } from "lucide-react";
import { formatDate } from "../../../lib/format";
import { EmptyState, Field, Panel } from "../../ui";
import type { useHr } from "../useHr";

export default function DocumentsTab({ s }: { s: ReturnType<typeof useHr> }) {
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
    </>
  );
}
