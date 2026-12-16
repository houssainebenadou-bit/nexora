"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Download, FileUp, RefreshCw } from "lucide-react";
import {
  api,
  canManage,
  errorMessage,
  isOwner,
  type AuditEntry,
  type BackupImportResult,
  type OrgSettings,
  type Organization,
} from "../lib/api";
import { datedFilename, downloadBlob } from "../lib/csv";
import { formatDateTime, formatNumber } from "../lib/format";
import { EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";

/* ------------------------------------------------------- legal settings */

export function OrgLegalSettings({
  d,
  role,
  notify,
  onOrganizationRenamed,
}: SectionProps & { onOrganizationRenamed?: (org: Organization) => void }) {
  const manage = canManage(role);
  const [form, setForm] = useState<OrgSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setForm(await api.orgSettings());
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (manage) void load();
    else setLoading(false);
  }, [load, manage]);

  if (!manage) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api.updateOrgSettings({
        name: form.name.trim(),
        legalName: form.legalName?.trim() || null,
        ice: form.ice?.trim() || null,
        taxId: form.taxId?.trim() || null,
        rc: form.rc?.trim() || null,
        address: form.address?.trim() || null,
        phone: form.phone?.trim() || null,
      });
      setForm(saved);
      notify(d.settings.legalSaved);
      if (onOrganizationRenamed && saved.name) {
        try {
          onOrganizationRenamed(await api.organization());
        } catch {
          // Header name refresh is best-effort.
        }
      }
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  const field = (
    label: string,
    key: keyof OrgSettings,
    required = false,
  ) => (
    <Field label={label} required={required} hint={required ? undefined : d.common.optional}>
      <input
        className="input"
        required={required}
        value={form?.[key] ?? ""}
        onChange={(e) => form && setForm({ ...form, [key]: e.target.value })}
      />
    </Field>
  );

  return (
    <Panel title={d.settings.legalTitle}>
      <p className="muted-text">{d.settings.legalHint}</p>
      {error ? (
        <ErrorBanner message={error} retryLabel={d.common.retry} onRetry={() => void load()} />
      ) : null}
      {loading && !form ? (
        <Loading label={d.common.loading} />
      ) : form ? (
        <form className="form-card form-card-plain" onSubmit={submit}>
          <div className="form-grid">
            {field(d.settings.organizationName, "name", true)}
            {field(d.settings.legalName, "legalName")}
            {field(d.settings.ice, "ice")}
            {field(d.settings.taxId, "taxId")}
            {field(d.settings.rc, "rc")}
            {field(d.common.phone, "phone")}
            {field(d.common.address, "address")}
          </div>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving || !form.name.trim()}>
              {saving ? d.common.saving : d.common.save}
            </button>
          </div>
        </form>
      ) : null}
    </Panel>
  );
}

/* --------------------------------------------------------------- audit log */

const PAGE_SIZE = 20;

export function AuditLog({ d, locale, role }: SectionProps) {
  const manage = canManage(role);
  const [items, setItems] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [entity, setEntity] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.auditLog({
        action: action.trim() || undefined,
        entity: entity.trim() || undefined,
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, entity, page]);

  useEffect(() => {
    if (!manage) return;
    const timer = setTimeout(() => void load(), action || entity ? 350 : 0);
    return () => clearTimeout(timer);
  }, [load, manage, action, entity]);

  if (!manage) return null;

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Panel
      title={d.settings.auditTitle}
      action={
        <button type="button" className="btn btn-ghost btn-small" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={14} aria-hidden className={loading ? "spin" : undefined} />
          {d.common.refresh}
        </button>
      }
    >
      <div className="filters-row">
        <input
          className="input select-inline"
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setPage(1);
          }}
          placeholder={d.settings.auditAllActions}
          aria-label={d.settings.auditAction}
        />
        <input
          className="input select-inline"
          value={entity}
          onChange={(e) => {
            setEntity(e.target.value);
            setPage(1);
          }}
          placeholder={d.settings.auditAllEntities}
          aria-label={d.settings.auditEntity}
        />
      </div>
      {error ? (
        <ErrorBanner
          message={`${d.settings.auditLoadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : loading && items.length === 0 ? (
        <Loading label={d.common.loading} />
      ) : items.length === 0 ? (
        <EmptyState message={d.settings.auditEmpty} />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.date}</th>
                  <th>{d.settings.auditActor}</th>
                  <th>{d.settings.auditAction}</th>
                  <th>{d.settings.auditEntity}</th>
                  <th>{d.common.name}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id}>
                    <td>{formatDateTime(locale, a.createdAt)}</td>
                    <td>{a.actorName || a.actorId?.slice(0, 8) || "—"}</td>
                    <td className="mono">{a.action}</td>
                    <td>
                      {a.entity}
                      {a.entityId ? (
                        <span className="mini-sub mono"> · {a.entityId.slice(0, 8)}</span>
                      ) : null}
                    </td>
                    <td className="audit-meta">
                      {a.metadata ? JSON.stringify(a.metadata).slice(0, 140) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pagination">
            <button
              type="button"
              className="btn btn-ghost btn-small"
              disabled={page <= 1 || loading}
              onClick={() => setPage(page - 1)}
            >
              {d.common.previous}
            </button>
            <span className="muted-text">
              {d.common.page} {formatNumber(locale, page)} {d.common.of}{" "}
              {formatNumber(locale, pageCount)} · {formatNumber(locale, total)}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              disabled={page >= pageCount || loading}
              onClick={() => setPage(page + 1)}
            >
              {d.common.next}
            </button>
          </div>
        </>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ backup */

export function BackupPanel({ d, locale, role, notify }: SectionProps) {
  const owner = isOwner(role);
  const [includeAudit, setIncludeAudit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!owner) return null;

  async function exportBackup() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await api.backupExport(includeAudit);
      downloadBlob(datedFilename("nexora-backup").replace(/\.csv$/, ".json"), blob);
      notify(d.settings.backupExported);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    if (busy) return;
    setError(null);
    setResult(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setError(d.settings.backupInvalidFile);
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      setError(d.settings.backupInvalidFile);
      return;
    }
    if (!window.confirm(d.settings.backupConfirmImport)) return;
    setBusy(true);
    try {
      // Accept either the raw backup object or a { backup: … } wrapper.
      const backup =
        "backup" in (parsed as Record<string, unknown>)
          ? (parsed as Record<string, unknown>).backup
          : parsed;
      const res = await api.backupImport(backup);
      setResult(res);
      notify(d.settings.backupImported);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Panel title={d.settings.backupTitle}>
      <p className="muted-text">{d.settings.backupHint}</p>
      {error ? <ErrorBanner message={error} /> : null}
      {result ? (
        <div className="banner banner-success" role="status">
          <span>
            {d.settings.backupImported}
            {Object.keys(result.counts).length > 0
              ? ` ${d.settings.backupCounts} : ${Object.entries(result.counts)
                  .map(([k, v]) => `${k} ${formatNumber(locale, v)}`)
                  .join(" · ")}`
              : ""}
          </span>
        </div>
      ) : null}
      <div className="toolbar-actions toolbar-actions-left">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeAudit}
            onChange={(e) => setIncludeAudit(e.target.checked)}
          />
          {d.settings.backupIncludeAudit}
        </label>
        <button type="button" className="btn btn-primary" onClick={() => void exportBackup()} disabled={busy}>
          <Download size={15} aria-hidden /> {d.settings.backupExport}
        </button>
        <label className="btn btn-ghost file-button">
          <FileUp size={15} aria-hidden /> {d.settings.backupImport}
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="visually-hidden"
            aria-label={d.settings.backupChooseFile}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importFile(file);
            }}
          />
        </label>
      </div>
    </Panel>
  );
}
