"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
} from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type DeliveryNote,
  type DeliveryNoteStatus,
} from "../lib/api";
import { downloadBlob } from "../lib/csv";
import { formatDate, formatDateTime, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";

function statusLabel(d: SectionProps["d"], status: DeliveryNoteStatus): string {
  return status === "DELIVERED"
    ? d.deliveryNotes.statusDelivered
    : status === "CANCELLED"
      ? d.deliveryNotes.statusCancelled
      : d.deliveryNotes.statusPrepared;
}

function statusTone(status: DeliveryNoteStatus): "gold" | "green" | "red" | "amber" {
  return status === "DELIVERED" ? "green" : status === "CANCELLED" ? "red" : "amber";
}

export default function DeliveryNotes({ d, locale, role, notify }: SectionProps) {
  const write = canWrite(role);
  const manage = canManage(role);
  const [notes, setNotes] = useState<DeliveryNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"" | DeliveryNoteStatus>("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DeliveryNote | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deliveringId, setDeliveringId] = useState<string | null>(null);
  const [receivedBy, setReceivedBy] = useState("");
  const [deliverError, setDeliverError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setNotes(await api.deliveryNotes(statusFilter || undefined));
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleDetail(note: DeliveryNote) {
    if (expandedId === note.id) {
      setExpandedId(null);
      setDetail(null);
      setDeliveringId(null);
      return;
    }
    setExpandedId(note.id);
    setDetail(note.items.length > 0 ? note : null);
    try {
      setDetail(await api.deliveryNote(note.id));
    } catch {
      // List payload may already carry the items; keep it as the detail.
      setDetail(note);
    }
  }

  async function downloadPdf(note: DeliveryNote) {
    if (busyId) return;
    setBusyId(note.id);
    setError(null);
    try {
      const blob = await api.deliveryNotePdf(note.id, locale);
      downloadBlob(`${note.number || `delivery-note-${note.id.slice(0, 8)}`}.pdf`, blob);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  function openDeliver(note: DeliveryNote) {
    setDeliveringId(note.id);
    setExpandedId(note.id);
    setDetail((prev) => (prev?.id === note.id ? prev : note));
    setReceivedBy("");
    setDeliverError(null);
  }

  async function submitDeliver(e: FormEvent, note: DeliveryNote) {
    e.preventDefault();
    if (busyId) return;
    if (!receivedBy.trim()) {
      setDeliverError(d.deliveryNotes.receivedByRequired);
      return;
    }
    setBusyId(note.id);
    setDeliverError(null);
    try {
      const updated = await api.deliverDeliveryNote(note.id, receivedBy.trim());
      notify(`${d.deliveryNotes.delivered} ${updated.number}`);
      setDeliveringId(null);
      setReceivedBy("");
      await load();
      setDetail(updated);
    } catch (err) {
      setDeliverError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(note: DeliveryNote) {
    if (busyId) return;
    if (!window.confirm(d.deliveryNotes.confirmCancel)) return;
    setBusyId(note.id);
    setError(null);
    try {
      await api.cancelDeliveryNote(note.id);
      notify(d.deliveryNotes.cancelled);
      setDeliveringId(null);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Panel
      title={d.deliveryNotes.listTitle}
      action={
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
          {d.common.refresh}
        </button>
      }
    >
      {error ? (
        <ErrorBanner
          message={`${d.deliveryNotes.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}
      <div className="filters-row">
        <select
          className="input select-inline"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          aria-label={d.common.status}
        >
          <option value="">{d.deliveryNotes.allStatuses}</option>
          <option value="PREPARED">{d.deliveryNotes.statusPrepared}</option>
          <option value="DELIVERED">{d.deliveryNotes.statusDelivered}</option>
          <option value="CANCELLED">{d.deliveryNotes.statusCancelled}</option>
        </select>
      </div>

      {loading && notes.length === 0 ? (
        <Loading label={d.common.loading} />
      ) : notes.length === 0 ? (
        <EmptyState message={d.deliveryNotes.empty} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{d.deliveryNotes.number}</th>
                <th>{d.deliveryNotes.recipient}</th>
                <th>{d.deliveryNotes.deliveryDate}</th>
                <th>{d.deliveryNotes.warehouse}</th>
                <th className="num">{d.sales.itemsCount}</th>
                <th>{d.common.status}</th>
                <th className="actions-col">{d.common.actions}</th>
              </tr>
            </thead>
            <tbody>
              {notes.map((note) => {
                const expanded = expandedId === note.id;
                const shown = expanded && detail?.id === note.id ? detail : note;
                return [
                  <tr key={note.id}>
                    <td className="mono">{note.number}</td>
                    <td>{note.recipientName || "—"}</td>
                    <td>{formatDate(locale, note.deliveryDate)}</td>
                    <td>{note.warehouseName || "—"}</td>
                    <td className="num">
                      {formatNumber(
                        locale,
                        note.items.reduce((sum, i) => sum + i.quantity, 0),
                      )}
                    </td>
                    <td>
                      <Badge tone={statusTone(note.status)}>
                        {statusLabel(d, note.status)}
                      </Badge>
                    </td>
                    <td className="actions-col">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => void toggleDetail(note)}
                          aria-expanded={expanded}
                        >
                          {expanded ? (
                            <ChevronUp size={14} aria-hidden />
                          ) : (
                            <ChevronDown size={14} aria-hidden />
                          )}
                          {d.common.view}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => void downloadPdf(note)}
                          disabled={busyId === note.id}
                          aria-label={`${d.deliveryNotes.downloadPdf} — ${note.number}`}
                        >
                          <Download size={14} aria-hidden /> PDF
                        </button>
                        {note.status === "PREPARED" && write ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => openDeliver(note)}
                            disabled={busyId === note.id}
                          >
                            <CheckCircle2 size={14} aria-hidden />{" "}
                            {d.deliveryNotes.markDelivered}
                          </button>
                        ) : null}
                        {note.status === "PREPARED" && manage ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small btn-danger-ghost"
                            onClick={() => void cancel(note)}
                            disabled={busyId === note.id}
                          >
                            <Ban size={14} aria-hidden /> {d.deliveryNotes.cancelNote}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>,
                  expanded ? (
                    <tr key={`${note.id}-detail`} className="detail-row">
                      <td colSpan={7}>
                        <div className="order-detail">
                          <h4>
                            {d.deliveryNotes.detail} · {shown.number}
                            {shown.orderId
                              ? ` · ${d.deliveryNotes.orderRef} ${shown.orderId.slice(0, 8)}`
                              : ""}
                          </h4>
                          <div className="grid-2 snapshot-grid">
                            <div>
                              <h5 className="snapshot-title">{d.deliveryNotes.recipient}</h5>
                              <div className="mini-sub">{shown.recipientName || "—"}</div>
                              {shown.address ? (
                                <div className="mini-sub">{shown.address}</div>
                              ) : null}
                            </div>
                            <div>
                              <h5 className="snapshot-title">{d.common.status}</h5>
                              <div className="mini-sub">
                                {statusLabel(d, shown.status)}
                                {shown.deliveredAt
                                  ? ` · ${d.deliveryNotes.deliveredAt} ${formatDateTime(locale, shown.deliveredAt)}`
                                  : ""}
                                {shown.receivedBy
                                  ? ` · ${d.deliveryNotes.receivedBy} : ${shown.receivedBy}`
                                  : ""}
                              </div>
                              {shown.warehouseName ? (
                                <div className="mini-sub">
                                  {d.deliveryNotes.warehouse} : {shown.warehouseName}
                                </div>
                              ) : null}
                            </div>
                          </div>
                          {shown.items.length === 0 ? (
                            <EmptyState message={d.common.none} />
                          ) : (
                            <table className="table table-inner">
                              <thead>
                                <tr>
                                  <th>{d.common.name}</th>
                                  <th>{d.inventory.sku}</th>
                                  <th className="num">{d.common.quantity}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {shown.items.map((item, i) => (
                                  <tr key={`${item.sku}-${i}`}>
                                    <td>{item.productName}</td>
                                    <td className="mono">{item.sku}</td>
                                    <td className="num">
                                      {formatNumber(locale, item.quantity)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                          {deliveringId === note.id && note.status === "PREPARED" && write ? (
                            <form
                              className="form-card form-card-plain deliver-form"
                              onSubmit={(e) => void submitDeliver(e, note)}
                            >
                              <h3>{d.deliveryNotes.markDelivered}</h3>
                              {deliverError ? <ErrorBanner message={deliverError} /> : null}
                              <Field label={d.deliveryNotes.receivedBy} required>
                                <input
                                  className="input"
                                  required
                                  autoFocus
                                  value={receivedBy}
                                  onChange={(e) => setReceivedBy(e.target.value)}
                                  placeholder={d.deliveryNotes.receivedByPlaceholder}
                                />
                              </Field>
                              <div className="form-actions">
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  onClick={() => setDeliveringId(null)}
                                  disabled={busyId === note.id}
                                >
                                  {d.common.cancel}
                                </button>
                                <button
                                  type="submit"
                                  className="btn btn-primary"
                                  disabled={busyId === note.id || !receivedBy.trim()}
                                >
                                  {busyId === note.id
                                    ? d.common.saving
                                    : d.deliveryNotes.confirmDeliver}
                                </button>
                              </div>
                            </form>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
