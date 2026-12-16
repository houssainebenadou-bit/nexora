"use client";

import { useCallback, useEffect, useState } from "react";
import { Ban, CheckCircle2, ChevronDown, ChevronUp, Download, RefreshCw } from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type Invoice,
  type InvoiceStatus,
} from "../lib/api";
import { downloadBlob } from "../lib/csv";
import { formatDate, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Loading, Panel, type SectionProps } from "./ui";
import DeliveryNotes from "./DeliveryNotes";

function statusLabel(d: SectionProps["d"], status: InvoiceStatus): string {
  return status === "PAID"
    ? d.invoices.statusPaid
    : status === "CANCELLED"
      ? d.invoices.statusCancelled
      : d.invoices.statusIssued;
}

function isOverdue(inv: Invoice): boolean {
  return (
    inv.status === "ISSUED" &&
    inv.dueDate !== null &&
    new Date(inv.dueDate).getTime() < Date.now()
  );
}

function snapshotLines(snap: Record<string, unknown> | null): string[] {
  if (!snap) return [];
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = snap[k];
      if (typeof v === "string" && v) return v;
    }
    return "";
  };
  return [
    pick("legalName", "name"),
    pick("address"),
    [pick("ice") ? `ICE : ${pick("ice")}` : "", pick("taxId") ? `IF : ${pick("taxId")}` : "", pick("rc") ? `RC : ${pick("rc")}` : ""]
      .filter(Boolean)
      .join(" · "),
    pick("email"),
    pick("phone"),
  ].filter(Boolean);
}

export default function Invoices(props: SectionProps) {
  const { d, locale, role, notify, onOpenCustomer } = props;
  const manage = canManage(role);
  const write = canWrite(role);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"" | InvoiceStatus>("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Invoice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Invoices carry no customerId: map orderId -> customerId for the
  // Customer 360 link on the customer name (additive, best-effort).
  const [customerByOrder, setCustomerByOrder] = useState<Map<string, string>>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setInvoices(await api.invoices(statusFilter || undefined));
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

  useEffect(() => {
    let cancelled = false;
    api
      .orders()
      .then((orders) => {
        if (cancelled) return;
        setCustomerByOrder(
          new Map(orders.filter((o) => o.customerId).map((o) => [o.id, o.customerId])),
        );
      })
      .catch(() => {
        // Link simply stays unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggleDetail(inv: Invoice) {
    if (expandedId === inv.id) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(inv.id);
    setDetail(inv.lines.length > 0 ? inv : null);
    try {
      setDetail(await api.invoice(inv.id));
    } catch {
      // List payload may already carry the lines; keep it as the detail.
      setDetail(inv);
    }
  }

  async function act(inv: Invoice, action: "pay" | "cancel" | "pdf") {
    if (busyId) return;
    if (action === "cancel" && !window.confirm(d.invoices.confirmCancel)) return;
    setBusyId(inv.id);
    setError(null);
    try {
      if (action === "pdf") {
        const blob = await api.invoicePdf(inv.id, locale);
        downloadBlob(`${inv.number || `invoice-${inv.id.slice(0, 8)}`}.pdf`, blob);
      } else if (action === "pay") {
        await api.payInvoice(inv.id);
        notify(d.invoices.invoicePaid);
        await load();
      } else {
        await api.cancelInvoice(inv.id);
        notify(d.invoices.invoiceCancelled);
        await load();
      }
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="stack">
      {error ? (
        <ErrorBanner
          message={`${d.invoices.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}
      <Panel
        title={d.invoices.listTitle}
        action={
          <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
            {d.common.refresh}
          </button>
        }
      >
        <div className="filters-row">
          <select
            className="input select-inline"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label={d.common.status}
          >
            <option value="">{d.invoices.allStatuses}</option>
            <option value="ISSUED">{d.invoices.statusIssued}</option>
            <option value="PAID">{d.invoices.statusPaid}</option>
            <option value="CANCELLED">{d.invoices.statusCancelled}</option>
          </select>
        </div>

        {loading && invoices.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : invoices.length === 0 ? (
          <EmptyState message={d.invoices.empty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.invoices.number}</th>
                  <th>{d.invoices.customer}</th>
                  <th>{d.invoices.issuedAt}</th>
                  <th>{d.invoices.dueDate}</th>
                  <th className="num">{d.invoices.subtotalHt}</th>
                  <th className="num">{d.invoices.totalTva}</th>
                  <th className="num">{d.invoices.totalTtc}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => {
                  const expanded = expandedId === inv.id;
                  const overdue = isOverdue(inv);
                  const shown = expanded && detail?.id === inv.id ? detail : inv;
                  return [
                    <tr key={inv.id} className={overdue ? "row-overdue" : undefined}>
                      <td className="mono">{inv.number}</td>
                      <td>
                        {onOpenCustomer && customerByOrder.has(inv.orderId) ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() =>
                              onOpenCustomer(customerByOrder.get(inv.orderId) as string)
                            }
                            aria-label={`${d.sales.viewCustomer360} — ${inv.customerName}`}
                          >
                            {inv.customerName || "—"}
                          </button>
                        ) : (
                          inv.customerName || "—"
                        )}
                      </td>
                      <td>{formatDate(locale, inv.issuedAt)}</td>
                      <td>
                        {formatDate(locale, inv.dueDate)}
                        {overdue ? (
                          <>
                            {" "}
                            <Badge tone="red">{d.common.overdue}</Badge>
                          </>
                        ) : null}
                      </td>
                      <td className="num">{formatMoney(locale, inv.subtotalHt)}</td>
                      <td className="num">{formatMoney(locale, inv.totalTva)}</td>
                      <td className="num">{formatMoney(locale, inv.totalTtc)}</td>
                      <td>
                        <Badge
                          tone={
                            inv.status === "PAID"
                              ? "green"
                              : inv.status === "CANCELLED"
                                ? "red"
                                : overdue
                                  ? "red"
                                  : "amber"
                          }
                        >
                          {statusLabel(d, inv.status)}
                        </Badge>
                      </td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => void toggleDetail(inv)}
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
                            onClick={() => void act(inv, "pdf")}
                            disabled={busyId === inv.id}
                            aria-label={`${d.invoices.downloadPdf} — ${inv.number}`}
                          >
                            <Download size={14} aria-hidden /> PDF
                          </button>
                          {inv.status === "ISSUED" && write ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => void act(inv, "pay")}
                              disabled={busyId === inv.id}
                            >
                              <CheckCircle2 size={14} aria-hidden /> {d.invoices.markPaid}
                            </button>
                          ) : null}
                          {inv.status === "ISSUED" && manage ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void act(inv, "cancel")}
                              disabled={busyId === inv.id}
                            >
                              <Ban size={14} aria-hidden /> {d.invoices.cancelInvoice}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>,
                    expanded ? (
                      <tr key={`${inv.id}-detail`} className="detail-row">
                        <td colSpan={9}>
                          <div className="order-detail">
                            <h4>
                              {d.invoices.detail} · {shown.number}
                              {shown.paidAt
                                ? ` · ${d.invoices.paidAt} ${formatDate(locale, shown.paidAt)}`
                                : ""}
                            </h4>
                            <div className="grid-2 snapshot-grid">
                              <div>
                                <h5 className="snapshot-title">{d.invoices.seller}</h5>
                                {snapshotLines(shown.orgSnapshot).map((line) => (
                                  <div key={line} className="mini-sub">
                                    {line}
                                  </div>
                                ))}
                              </div>
                              <div>
                                <h5 className="snapshot-title">{d.invoices.buyer}</h5>
                                {snapshotLines(shown.customerSnapshot).map((line) => (
                                  <div key={line} className="mini-sub">
                                    {line}
                                  </div>
                                ))}
                              </div>
                            </div>
                            {shown.lines.length === 0 ? (
                              <EmptyState message={d.common.none} />
                            ) : (
                              <table className="table table-inner">
                                <thead>
                                  <tr>
                                    <th>{d.common.name}</th>
                                    <th>{d.inventory.sku}</th>
                                    <th className="num">{d.common.quantity}</th>
                                    <th className="num">{d.invoices.unitPriceHt}</th>
                                    <th className="num">{d.inventory.taxRate}</th>
                                    {(shown.discountHt ?? 0) > 0 ? (
                                      <th className="num">{d.invoices.discount}</th>
                                    ) : null}
                                    <th className="num">{d.invoices.lineHt}</th>
                                    <th className="num">{d.invoices.lineTva}</th>
                                    <th className="num">{d.invoices.lineTtc}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {shown.lines.map((l, i) => (
                                    <tr key={`${l.sku}-${i}`}>
                                      <td>{l.productName}</td>
                                      <td className="mono">{l.sku}</td>
                                      <td className="num">{formatNumber(locale, l.quantity)}</td>
                                      <td className="num">{formatMoney(locale, l.unitPrice)}</td>
                                      <td className="num">{formatNumber(locale, l.taxRate)} %</td>
                                      {(shown.discountHt ?? 0) > 0 ? (
                                        <td className="num">
                                          {(l.discountHt ?? 0) > 0
                                            ? `-${formatMoney(locale, l.discountHt)}`
                                            : "—"}
                                        </td>
                                      ) : null}
                                      <td className="num">{formatMoney(locale, l.lineHt)}</td>
                                      <td className="num">{formatMoney(locale, l.lineTva)}</td>
                                      <td className="num">{formatMoney(locale, l.lineTtc)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            <div className="invoice-totals">
                              {(shown.discountHt ?? 0) > 0 ? (
                                <>
                                  <span>
                                    {d.invoices.grossHt} :{" "}
                                    <strong>
                                      {formatMoney(
                                        locale,
                                        shown.subtotalHt + (shown.discountHt ?? 0),
                                      )}
                                    </strong>
                                  </span>
                                  <span>
                                    {d.invoices.discount}
                                    {shown.discountLabel
                                      ? ` (${shown.discountLabel})`
                                      : ""}{" "}
                                    :{" "}
                                    <strong>
                                      -{formatMoney(locale, shown.discountHt)}
                                    </strong>
                                  </span>
                                </>
                              ) : null}
                              <span>
                                {d.invoices.subtotalHt} :{" "}
                                <strong>{formatMoney(locale, shown.subtotalHt)}</strong>
                              </span>
                              <span>
                                {d.invoices.totalTva} :{" "}
                                <strong>{formatMoney(locale, shown.totalTva)}</strong>
                              </span>
                              <span>
                                {d.invoices.totalTtc} :{" "}
                                <strong>{formatMoney(locale, shown.totalTtc)}</strong>
                              </span>
                            </div>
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
      <DeliveryNotes {...props} />
    </div>
  );
}
