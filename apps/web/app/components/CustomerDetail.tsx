"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  CircleDollarSign,
  Clock,
  FileText,
  Receipt,
  RefreshCw,
  ShoppingCart,
  Undo2,
  Wallet,
} from "lucide-react";
import {
  api,
  canWrite,
  errorMessage,
  type Customer360,
  type Customer360EventType,
  type InvoiceStatus,
} from "../lib/api";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Loading, Panel, type SectionProps } from "./ui";

type Tab = "timeline" | "orders" | "invoices" | "returns";

function invoiceStatusLabel(d: SectionProps["d"], status: InvoiceStatus): string {
  return status === "PAID"
    ? d.invoices.statusPaid
    : status === "CANCELLED"
      ? d.invoices.statusCancelled
      : d.invoices.statusIssued;
}

function invoiceTone(status: InvoiceStatus): "green" | "red" | "amber" {
  return status === "PAID" ? "green" : status === "CANCELLED" ? "red" : "amber";
}

export default function CustomerDetail({
  d,
  locale,
  role,
  notify,
  customerId,
  onBack,
}: SectionProps & { customerId: string; onBack: () => void }) {
  const write = canWrite(role);
  const [data, setData] = useState<Customer360 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("timeline");
  const [notes, setNotes] = useState("");
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.customer360(customerId);
      setData(result);
      setNotes(result.customer.notes ?? "");
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveNotes(e: FormEvent) {
    e.preventDefault();
    if (notesSaving || !write) return;
    setNotesSaving(true);
    setNotesError(null);
    try {
      const value = notes.trim() ? notes : null;
      await api.updateCustomerNotes(customerId, value);
      setData((prev) =>
        prev ? { ...prev, customer: { ...prev.customer, notes: value } } : prev,
      );
      notify(d.customer360.notesSaved);
    } catch (err) {
      setNotesError(errorMessage(err, d));
    } finally {
      setNotesSaving(false);
    }
  }

  async function clearNotes() {
    if (notesSaving || !write) return;
    setNotesSaving(true);
    setNotesError(null);
    try {
      await api.updateCustomerNotes(customerId, null);
      setNotes("");
      setData((prev) =>
        prev ? { ...prev, customer: { ...prev.customer, notes: null } } : prev,
      );
      notify(d.customer360.notesSaved);
    } catch (err) {
      setNotesError(errorMessage(err, d));
    } finally {
      setNotesSaving(false);
    }
  }

  const backButton = (
    <button type="button" className="btn btn-ghost" onClick={onBack}>
      <ArrowLeft size={15} aria-hidden /> {d.customer360.back}
    </button>
  );

  if (loading && !data) {
    return (
      <div className="stack">
        <div>{backButton}</div>
        <Loading label={d.common.loading} />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="stack">
        <div>{backButton}</div>
        <ErrorBanner
          message={`${d.customer360.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      </div>
    );
  }
  if (!data) return null;

  const { customer, stats } = data;
  const overdue = stats.overdueTtc > 0 || stats.overdueCount > 0;

  const cards = [
    {
      label: d.customer360.totalSpent,
      value: formatMoney(locale, stats.totalSpentTtc),
      sub: `${d.customer360.totalSpentHt} : ${formatMoney(locale, stats.totalSpentHt)}`,
      icon: CircleDollarSign,
      warn: false,
    },
    {
      label: d.customer360.outstanding,
      value: formatMoney(locale, stats.outstandingTtc),
      sub: `${d.customer360.invoiced} : ${formatMoney(locale, stats.invoicedTtc)} · ${d.customer360.paid} : ${formatMoney(locale, stats.paidTtc)}`,
      icon: Wallet,
      warn: false,
    },
    {
      label: d.customer360.overdue,
      value: formatMoney(locale, stats.overdueTtc),
      sub: `${formatNumber(locale, stats.overdueCount)} ${d.customer360.overdueCount}`,
      icon: Clock,
      warn: overdue,
    },
    {
      label: d.customer360.returnsCredit,
      value: formatMoney(locale, stats.returnsCreditTtc),
      sub: `${formatNumber(locale, stats.returnsCount)} ${d.customer360.returnsCount}`,
      icon: Undo2,
      warn: false,
    },
    {
      label: d.customer360.ordersCount,
      value: formatNumber(locale, stats.ordersCount),
      sub: `${d.customer360.averageOrder} : ${formatMoney(locale, stats.averageOrderTtc)}`,
      icon: ShoppingCart,
      warn: false,
    },
    {
      label: d.customer360.lastOrder,
      value: formatDate(locale, stats.lastOrderAt),
      sub: `${d.customer360.firstOrder} : ${formatDate(locale, stats.firstOrderAt)}`,
      icon: Receipt,
      warn: false,
    },
  ];

  const eventLabel = (type: Customer360EventType): string =>
    type === "invoice_issued"
      ? d.customer360.eventInvoiceIssued
      : type === "invoice_paid"
        ? d.customer360.eventInvoicePaid
        : type === "return"
          ? d.customer360.eventReturn
          : d.customer360.eventOrder;

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "timeline", label: d.customer360.tabTimeline, count: data.timeline.length },
    { id: "orders", label: d.customer360.tabOrders, count: data.orders.length },
    { id: "invoices", label: d.customer360.tabInvoices, count: data.invoices.length },
    { id: "returns", label: d.customer360.tabReturns, count: data.returns.length },
  ];

  return (
    <div className="stack">
      <div className="toolbar-actions">
        {backButton}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
          {d.common.refresh}
        </button>
      </div>
      {error ? <ErrorBanner message={`${d.customer360.loadError} ${error}`} /> : null}

      <Panel title={`${d.customer360.title} · ${customer.name}`}>
        <div className="customer-head">
          <div className="mini-main">
            <span className="mini-title">{customer.name}</span>
            <span className="mini-sub">
              {[customer.email, customer.phone, customer.address].filter(Boolean).join(" · ") ||
                "—"}
            </span>
            <span className="mini-sub">
              {d.customer360.memberSince} {formatDate(locale, customer.createdAt)}
            </span>
          </div>
          {overdue ? <Badge tone="red">{d.common.overdue}</Badge> : null}
        </div>

        <div className="metrics-grid metrics-grid-3">
          {cards.map((card) => (
            <div
              key={card.label}
              className={`metric-card${card.warn ? " metric-card-warn" : ""}`}
            >
              <span className={`metric-icon${card.warn ? " metric-icon-warn" : ""}`}>
                <card.icon size={17} aria-hidden />
              </span>
              <div className={`metric-value${card.warn ? " metric-negative" : ""}`}>
                {card.value}
              </div>
              <div className="metric-label">{card.label}</div>
              <div className="metric-note">{card.sub}</div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title={d.customer360.notesTitle}>
        {notesError ? <ErrorBanner message={notesError} /> : null}
        {write ? (
          <form onSubmit={saveNotes} className="notes-form">
            <textarea
              className="input textarea"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={d.customer360.notesPlaceholder}
              aria-label={d.customer360.notesTitle}
            />
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void clearNotes()}
                disabled={notesSaving || (!notes && !customer.notes)}
              >
                {d.customer360.notesClear}
              </button>
              <button type="submit" className="btn btn-primary" disabled={notesSaving}>
                {notesSaving ? d.common.saving : d.customer360.notesSave}
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="muted-text">{customer.notes || d.customer360.notesEmpty}</p>
            <p className="disclaimer">{d.customer360.notesReadOnly}</p>
          </>
        )}
      </Panel>

      <Panel title={tabs.find((t) => t.id === tab)?.label ?? d.customer360.tabTimeline}>
        <div className="tab-row" role="tablist" aria-label={d.customer360.title}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`btn btn-small ${tab === t.id ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setTab(t.id)}
            >
              {t.label} ({formatNumber(locale, t.count)})
            </button>
          ))}
        </div>

        {tab === "timeline" ? (
          data.timeline.length === 0 ? (
            <EmptyState message={d.customer360.timelineEmpty} />
          ) : (
            <ul className="mini-list">
              {data.timeline.map((event, i) => (
                <li key={`${event.type}-${event.id}-${i}`}>
                  <span className="metric-icon">
                    {event.type === "return" ? (
                      <Undo2 size={15} aria-hidden />
                    ) : event.type === "order" ? (
                      <ShoppingCart size={15} aria-hidden />
                    ) : (
                      <FileText size={15} aria-hidden />
                    )}
                  </span>
                  <div className="mini-main">
                    <span className="mini-title">
                      {eventLabel(event.type)}
                      {event.number ? (
                        <>
                          {" "}
                          <span className="mono">{event.number}</span>
                        </>
                      ) : null}
                    </span>
                    <span className="mini-sub">{formatDateTime(locale, event.at)}</span>
                  </div>
                  <div className="mini-side">
                    {event.amountTtc !== null ? (
                      <span className="mini-amount">
                        {event.type === "return" ? "−" : ""}
                        {formatMoney(locale, event.amountTtc)}
                      </span>
                    ) : null}
                    {event.status ? <Badge tone="muted">{event.status}</Badge> : null}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}

        {tab === "orders" ? (
          data.orders.length === 0 ? (
            <EmptyState message={d.customer360.ordersEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.common.date}</th>
                    <th>{d.customer360.reference}</th>
                    <th className="num">{d.customer360.itemsCount}</th>
                    <th className="num">{d.invoices.subtotalHt}</th>
                    <th className="num">{d.invoices.totalTtc}</th>
                    <th>{d.returns.invoice}</th>
                    <th className="num">{d.customer360.credit}</th>
                    <th>{d.common.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.orders.map((order) => (
                    <tr key={order.id}>
                      <td>{formatDateTime(locale, order.createdAt)}</td>
                      <td className="mono">{order.reference}</td>
                      <td className="num">{formatNumber(locale, order.itemsCount)}</td>
                      <td className="num">{formatMoney(locale, order.totalHt)}</td>
                      <td className="num">{formatMoney(locale, order.totalTtc)}</td>
                      <td>
                        {order.invoiceNumber ? (
                          <>
                            <span className="mono">{order.invoiceNumber}</span>{" "}
                            {order.invoiceStatus ? (
                              <Badge tone={invoiceTone(order.invoiceStatus)}>
                                {invoiceStatusLabel(d, order.invoiceStatus)}
                              </Badge>
                            ) : null}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="num">
                        {order.returnsCreditTtc > 0
                          ? `−${formatMoney(locale, order.returnsCreditTtc)}`
                          : "—"}
                      </td>
                      <td>
                        <Badge tone={order.status === "CONFIRMED" ? "green" : "red"}>
                          {order.status === "CONFIRMED" ? d.sales.confirmed : d.sales.cancelled}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}

        {tab === "invoices" ? (
          data.invoices.length === 0 ? (
            <EmptyState message={d.customer360.invoicesEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.invoices.number}</th>
                    <th>{d.customer360.issuedAt}</th>
                    <th>{d.customer360.dueDate}</th>
                    <th className="num">{d.invoices.totalTtc}</th>
                    <th className="num">{d.customer360.credit}</th>
                    <th className="num">{d.customer360.remaining}</th>
                    <th>{d.common.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.invoices.map((invoice) => {
                    const isOverdue =
                      invoice.status === "ISSUED" &&
                      invoice.dueDate !== null &&
                      new Date(invoice.dueDate).getTime() < Date.now() &&
                      invoice.remainingTtc > 0;
                    return (
                      <tr key={invoice.id} className={isOverdue ? "row-overdue" : undefined}>
                        <td className="mono">{invoice.number}</td>
                        <td>{formatDate(locale, invoice.issuedAt)}</td>
                        <td>
                          {formatDate(locale, invoice.dueDate)}
                          {isOverdue ? (
                            <>
                              {" "}
                              <Badge tone="red">{d.common.overdue}</Badge>
                            </>
                          ) : null}
                          {invoice.paidAt ? (
                            <div className="mini-sub">
                              {d.customer360.paidAt} {formatDate(locale, invoice.paidAt)}
                            </div>
                          ) : null}
                        </td>
                        <td className="num">{formatMoney(locale, invoice.totalTtc)}</td>
                        <td className="num">
                          {invoice.creditTtc > 0
                            ? `−${formatMoney(locale, invoice.creditTtc)}`
                            : "—"}
                        </td>
                        <td className="num">
                          <strong>{formatMoney(locale, invoice.remainingTtc)}</strong>
                        </td>
                        <td>
                          <Badge tone={isOverdue ? "red" : invoiceTone(invoice.status)}>
                            {invoiceStatusLabel(d, invoice.status)}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : null}

        {tab === "returns" ? (
          data.returns.length === 0 ? (
            <EmptyState message={d.customer360.returnsEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.returns.number}</th>
                    <th>{d.customer360.confirmedAt}</th>
                    <th>{d.returns.reason}</th>
                    <th>{d.returns.invoice}</th>
                    <th className="num">{d.returns.totalTtc}</th>
                    <th>{d.common.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.returns.map((ret) => (
                    <tr key={ret.id}>
                      <td className="mono">{ret.number}</td>
                      <td>{formatDate(locale, ret.confirmedAt)}</td>
                      <td>{ret.reason ?? "—"}</td>
                      <td className="mono">{ret.invoiceNumber ?? "—"}</td>
                      <td className="num">−{formatMoney(locale, ret.totalTtc)}</td>
                      <td>
                        <Badge tone={ret.status === "CONFIRMED" ? "green" : "red"}>
                          {ret.status === "CONFIRMED"
                            ? d.returns.statusConfirmed
                            : d.returns.statusCancelled}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </Panel>
    </div>
  );
}
