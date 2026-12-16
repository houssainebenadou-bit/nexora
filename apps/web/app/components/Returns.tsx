"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Ban,
  ChevronDown,
  ChevronUp,
  Download,
  Plus,
  RefreshCw,
  Undo2,
} from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type CustomerReturn,
  type Order,
  type Product,
  type ReturnCondition,
  type ReturnStatus,
  type Warehouse,
} from "../lib/api";
import { downloadBlob } from "../lib/csv";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";

interface ReturnLineState {
  quantity: string;
  condition: ReturnCondition;
}

function statusLabel(d: SectionProps["d"], status: ReturnStatus): string {
  return status === "CANCELLED" ? d.returns.statusCancelled : d.returns.statusConfirmed;
}

export default function Returns({
  d,
  locale,
  role,
  notify,
  initialOrderId,
}: SectionProps & { initialOrderId?: string | null }) {
  const write = canWrite(role);
  const manage = canManage(role);

  const [returns, setReturns] = useState<CustomerReturn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"" | ReturnStatus>("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create flow
  const [formOpen, setFormOpen] = useState(false);
  const [confirmedOrders, setConfirmedOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [orderId, setOrderId] = useState("");
  const [alreadyReturned, setAlreadyReturned] = useState<Map<string, number>>(new Map());
  const [returnedWarning, setReturnedWarning] = useState<string | null>(null);
  const [lines, setLines] = useState<Record<string, ReturnLineState>>({});
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [reason, setReason] = useState("");
  const [productsById, setProductsById] = useState<Map<string, Product>>(new Map());
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const initialOrderHandled = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReturns(await api.returns({ status: statusFilter || undefined }));
    } catch (err) {
      // Endpoint may not be live yet on older deployments: show the error
      // with a retry instead of crashing the section.
      setError(errorMessage(err, d));
      setReturns([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedOrder = useMemo(
    () => confirmedOrders.find((o) => o.id === orderId) ?? null,
    [confirmedOrders, orderId],
  );

  const returnableOf = useCallback(
    (orderItemId: string, sold: number) =>
      Math.max(0, sold - (alreadyReturned.get(orderItemId) ?? 0)),
    [alreadyReturned],
  );

  /** Estimated credit TTC from order prices + product VAT rates. */
  const estimatedCredit = useMemo(() => {
    if (!selectedOrder) return 0;
    return selectedOrder.items.reduce((sum, item) => {
      const qty = Number(lines[item.id]?.quantity ?? 0);
      if (!Number.isFinite(qty) || qty <= 0) return sum;
      const taxRate = productsById.get(item.productId)?.taxRate ?? 0;
      return sum + item.unitPrice * qty * (1 + taxRate / 100);
    }, 0);
  }, [selectedOrder, lines, productsById]);

  const selectOrder = useCallback(
    async (nextOrderId: string, orders: Order[]) => {
      setOrderId(nextOrderId);
      setFormError(null);
      setReturnedWarning(null);
      setAlreadyReturned(new Map());
      const order = orders.find((o) => o.id === nextOrderId);
      setLines(
        Object.fromEntries(
          (order?.items ?? []).map((item) => [
            item.id,
            { quantity: "0", condition: "RESELLABLE" as ReturnCondition },
          ]),
        ),
      );
      setWarehouseId(order?.warehouseId ?? "");
      if (!nextOrderId) return;
      try {
        const previous = await api.returns({ orderId: nextOrderId });
        const map = new Map<string, number>();
        for (const ret of previous) {
          if (ret.status !== "CONFIRMED") continue;
          for (const item of ret.items) {
            map.set(item.orderItemId, (map.get(item.orderItemId) ?? 0) + item.quantity);
          }
        }
        setAlreadyReturned(map);
      } catch {
        setReturnedWarning(d.returns.alreadyReturnedLoadError);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const openForm = useCallback(
    async (preselectedOrderId?: string) => {
      setFormOpen(true);
      setFormError(null);
      setReason("");
      setOrdersLoading(true);
      try {
        const [orders, warehouseRows, productRows] = await Promise.all([
          api.orders("CONFIRMED"),
          api.warehouses().catch(() => [] as Warehouse[]),
          api.products().catch(() => [] as Product[]),
        ]);
        setConfirmedOrders(orders);
        setWarehouses(warehouseRows.filter((w) => !w.archivedAt));
        setProductsById(new Map(productRows.map((p) => [p.id, p])));
        const target =
          preselectedOrderId && orders.some((o) => o.id === preselectedOrderId)
            ? preselectedOrderId
            : "";
        await selectOrder(target, orders);
      } catch (err) {
        setFormError(`${d.returns.orderLoadError} ${errorMessage(err, d)}`);
        setConfirmedOrders([]);
      } finally {
        setOrdersLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectOrder],
  );

  // Entry point from the Sales orders list ("Retour" on a confirmed order).
  useEffect(() => {
    if (initialOrderId && write && !initialOrderHandled.current) {
      initialOrderHandled.current = true;
      void openForm(initialOrderId);
    }
  }, [initialOrderId, write, openForm]);

  async function submitReturn(e: FormEvent) {
    e.preventDefault();
    // No idempotency key on POST /returns: the submit button stays
    // disabled while pending so a double click cannot double-return.
    if (submitting || !selectedOrder) return;
    const items: { orderItemId: string; quantity: number; condition: ReturnCondition }[] = [];
    for (const item of selectedOrder.items) {
      const line = lines[item.id];
      const qty = Number(line?.quantity ?? 0);
      if (!Number.isInteger(qty) || qty <= 0) continue;
      if (qty > returnableOf(item.id, item.quantity)) {
        setFormError(d.returns.qtyCapped);
        return;
      }
      items.push({ orderItemId: item.id, quantity: qty, condition: line.condition });
    }
    if (items.length === 0) {
      setFormError(d.returns.needOrderAndLine);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const created = await api.createReturn({
        orderId: selectedOrder.id,
        warehouseId: warehouseId || undefined,
        reason: reason.trim() || undefined,
        items,
      });
      notify(`${d.returns.created} ${created.number}`);
      setFormOpen(false);
      setStatusFilter("");
      // Refetch unfiltered (the load() closure still holds the old filter).
      try {
        const rows = await api.returns();
        setReturns(rows.some((r) => r.id === created.id) ? rows : [created, ...rows]);
      } catch {
        setReturns((prev) =>
          prev.some((r) => r.id === created.id) ? prev : [created, ...prev],
        );
      }
      setExpandedId(created.id);
    } catch (err) {
      // Server errors (400 over-return, 404…) are shown verbatim.
      setFormError(errorMessage(err, d));
    } finally {
      setSubmitting(false);
    }
  }

  async function downloadPdf(ret: CustomerReturn) {
    if (busyId) return;
    setBusyId(ret.id);
    setError(null);
    try {
      const blob = await api.returnPdf(ret.id, locale);
      downloadBlob(`${ret.number || `return-${ret.id.slice(0, 8)}`}.pdf`, blob);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(ret: CustomerReturn) {
    if (busyId) return;
    if (!window.confirm(d.returns.confirmCancel)) return;
    setBusyId(ret.id);
    setError(null);
    try {
      const updated = await api.cancelReturn(ret.id);
      notify(d.returns.cancelled);
      setReturns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}
      {error ? (
        <ErrorBanner
          message={`${d.returns.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}

      <Panel
        title={d.returns.listTitle}
        action={
          <div className="toolbar-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
              {d.common.refresh}
            </button>
            {write ? (
              <button type="button" className="btn btn-primary" onClick={() => void openForm()}>
                <Plus size={15} aria-hidden /> {d.returns.newReturn}
              </button>
            ) : null}
          </div>
        }
      >
        <div className="filters-row">
          <select
            className="input select-inline"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label={d.common.status}
          >
            <option value="">{d.returns.allStatuses}</option>
            <option value="CONFIRMED">{d.returns.statusConfirmed}</option>
            <option value="CANCELLED">{d.returns.statusCancelled}</option>
          </select>
        </div>

        {formOpen && write ? (
          <form className="form-card" onSubmit={submitReturn}>
            <h3>
              <Undo2 size={15} aria-hidden /> {d.returns.newReturn}
            </h3>
            {formError ? <ErrorBanner message={formError} /> : null}
            {returnedWarning ? (
              <div className="banner banner-info" role="status">
                {returnedWarning}
              </div>
            ) : null}
            {ordersLoading ? (
              <Loading label={d.common.loading} />
            ) : confirmedOrders.length === 0 ? (
              <div className="banner banner-info">{d.returns.noConfirmedOrders}</div>
            ) : (
              <>
                <Field label={d.returns.order} required>
                  <select
                    className="input"
                    required
                    value={orderId}
                    onChange={(e) => void selectOrder(e.target.value, confirmedOrders)}
                  >
                    <option value="">{d.returns.selectOrder}</option>
                    {confirmedOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {formatDateTime(locale, o.createdAt)} — {o.customerName} —{" "}
                        {formatMoney(locale, o.total)} ({o.id.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </Field>

                {selectedOrder ? (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>{d.common.name}</th>
                          <th>{d.inventory.sku}</th>
                          <th className="num">{d.returns.sold}</th>
                          <th className="num">{d.returns.alreadyReturned}</th>
                          <th className="num">{d.returns.returnable}</th>
                          <th className="num">{d.returns.returnQty}</th>
                          <th>{d.returns.condition}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedOrder.items.map((item) => {
                          const returned = alreadyReturned.get(item.id) ?? 0;
                          const returnable = returnableOf(item.id, item.quantity);
                          const line = lines[item.id] ?? {
                            quantity: "0",
                            condition: "RESELLABLE" as ReturnCondition,
                          };
                          return (
                            <tr key={item.id}>
                              <td>{item.productName}</td>
                              <td className="mono">{item.sku}</td>
                              <td className="num">{formatNumber(locale, item.quantity)}</td>
                              <td className="num">{formatNumber(locale, returned)}</td>
                              <td className="num">
                                <strong>{formatNumber(locale, returnable)}</strong>
                              </td>
                              <td className="num">
                                <input
                                  className="input receive-qty"
                                  type="number"
                                  min="0"
                                  max={returnable}
                                  step="1"
                                  value={line.quantity}
                                  disabled={returnable === 0}
                                  aria-label={`${d.returns.returnQty} — ${item.productName}`}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const parsed = Number(raw);
                                    const capped =
                                      raw === "" || !Number.isFinite(parsed)
                                        ? raw
                                        : String(
                                            Math.max(0, Math.min(returnable, Math.trunc(parsed))),
                                          );
                                    setLines({
                                      ...lines,
                                      [item.id]: { ...line, quantity: capped },
                                    });
                                  }}
                                />
                              </td>
                              <td>
                                <select
                                  className="input select-inline"
                                  value={line.condition}
                                  disabled={returnable === 0}
                                  aria-label={`${d.returns.condition} — ${item.productName}`}
                                  onChange={(e) =>
                                    setLines({
                                      ...lines,
                                      [item.id]: {
                                        ...line,
                                        condition: e.target.value as ReturnCondition,
                                      },
                                    })
                                  }
                                >
                                  <option value="RESELLABLE">
                                    {d.returns.conditionResellable}
                                  </option>
                                  <option value="DAMAGED">{d.returns.conditionDamaged}</option>
                                </select>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                <div className="form-grid">
                  {warehouses.length > 0 ? (
                    <Field label={d.returns.warehouse}>
                      <select
                        className="input"
                        value={warehouseId}
                        onChange={(e) => setWarehouseId(e.target.value)}
                      >
                        <option value="">{d.inventory.defaultWarehouse}</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                            {w.isDefault ? ` (${d.inventory.isDefault})` : ""}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  <Field label={d.returns.reason} hint={d.common.optional}>
                    <input
                      className="input"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={d.returns.reasonPlaceholder}
                    />
                  </Field>
                </div>

                <div className="order-form-footer">
                  <span className="estimated-total">
                    {d.returns.estimatedCredit} :{" "}
                    <strong>{formatMoney(locale, estimatedCredit)}</strong>
                  </span>
                </div>
              </>
            )}

            <div className="form-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setFormOpen(false)}
                disabled={submitting}
              >
                {d.common.cancel}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || ordersLoading || !selectedOrder}
              >
                {submitting ? d.returns.submitting : d.returns.submit}
              </button>
            </div>
          </form>
        ) : null}

        {loading && returns.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : returns.length === 0 ? (
          <EmptyState message={d.returns.empty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.returns.number}</th>
                  <th>{d.common.date}</th>
                  <th>{d.returns.customer}</th>
                  <th>{d.returns.invoice}</th>
                  <th>{d.returns.warehouse}</th>
                  <th className="num">{d.returns.totalTtc}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {returns.map((ret) => {
                  const expanded = expandedId === ret.id;
                  return [
                    <tr key={ret.id}>
                      <td className="mono">{ret.number}</td>
                      <td>{formatDate(locale, ret.confirmedAt ?? ret.createdAt)}</td>
                      <td>{ret.customerName || "—"}</td>
                      <td className="mono">{ret.invoiceNumber ?? "—"}</td>
                      <td>{ret.warehouseName ?? "—"}</td>
                      <td className="num">{formatMoney(locale, ret.totalTtc)}</td>
                      <td>
                        <Badge tone={ret.status === "CONFIRMED" ? "green" : "red"}>
                          {statusLabel(d, ret.status)}
                        </Badge>
                      </td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => setExpandedId(expanded ? null : ret.id)}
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
                            onClick={() => void downloadPdf(ret)}
                            disabled={busyId === ret.id}
                            aria-label={`${d.returns.downloadPdf} — ${ret.number}`}
                          >
                            <Download size={14} aria-hidden /> PDF
                          </button>
                          {ret.status === "CONFIRMED" && manage ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void cancel(ret)}
                              disabled={busyId === ret.id}
                            >
                              <Ban size={14} aria-hidden /> {d.returns.cancelReturn}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>,
                    expanded ? (
                      <tr key={`${ret.id}-detail`} className="detail-row">
                        <td colSpan={8}>
                          <div className="order-detail">
                            <h4>
                              {d.returns.detail} · {ret.number}
                              {ret.orderId
                                ? ` · ${d.returns.order} ${ret.orderId.slice(0, 8)}`
                                : ""}
                              {ret.confirmedAt
                                ? ` · ${d.returns.confirmedAt} ${formatDateTime(locale, ret.confirmedAt)}`
                                : ""}
                              {ret.cancelledAt
                                ? ` · ${d.returns.cancelledAt} ${formatDateTime(locale, ret.cancelledAt)}`
                                : ""}
                            </h4>
                            {ret.reason ? (
                              <p className="muted-text">
                                {d.returns.reason} : {ret.reason}
                              </p>
                            ) : null}
                            {ret.items.length === 0 ? (
                              <EmptyState message={d.common.none} />
                            ) : (
                              <table className="table table-inner">
                                <thead>
                                  <tr>
                                    <th>{d.common.name}</th>
                                    <th>{d.inventory.sku}</th>
                                    <th>{d.returns.condition}</th>
                                    <th className="num">{d.common.quantity}</th>
                                    <th className="num">{d.returns.unitPriceHt}</th>
                                    <th className="num">{d.inventory.taxRate}</th>
                                    <th className="num">{d.returns.lineHt}</th>
                                    <th className="num">{d.returns.lineTva}</th>
                                    <th className="num">{d.returns.lineTtc}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {ret.items.map((item) => (
                                    <tr key={item.id}>
                                      <td>{item.productName}</td>
                                      <td className="mono">{item.sku}</td>
                                      <td>
                                        <Badge
                                          tone={item.condition === "DAMAGED" ? "red" : "green"}
                                        >
                                          {item.condition === "DAMAGED"
                                            ? d.returns.conditionDamaged
                                            : d.returns.conditionResellable}
                                        </Badge>
                                      </td>
                                      <td className="num">
                                        {formatNumber(locale, item.quantity)}
                                      </td>
                                      <td className="num">
                                        {formatMoney(locale, item.unitPrice)}
                                      </td>
                                      <td className="num">
                                        {formatNumber(locale, item.taxRate)} %
                                      </td>
                                      <td className="num">{formatMoney(locale, item.lineHt)}</td>
                                      <td className="num">{formatMoney(locale, item.lineTva)}</td>
                                      <td className="num">{formatMoney(locale, item.lineTtc)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            <div className="invoice-totals">
                              <span>
                                {d.returns.subtotalHt} :{" "}
                                <strong>{formatMoney(locale, ret.subtotalHt)}</strong>
                              </span>
                              <span>
                                {d.returns.totalTva} :{" "}
                                <strong>{formatMoney(locale, ret.totalTva)}</strong>
                              </span>
                              <span>
                                {d.returns.totalTtc} :{" "}
                                <strong>{formatMoney(locale, ret.totalTtc)}</strong>
                              </span>
                            </div>
                            <div className="credit-box">
                              <h5 className="snapshot-title">{d.returns.creditTitle}</h5>
                              {ret.credit ? (
                                <div className="invoice-totals credit-totals">
                                  <span>
                                    {d.returns.invoice}{" "}
                                    <strong className="mono">{ret.credit.invoiceNumber}</strong>{" "}
                                    <Badge
                                      tone={
                                        ret.credit.invoiceStatus === "PAID"
                                          ? "green"
                                          : ret.credit.invoiceStatus === "CANCELLED"
                                            ? "red"
                                            : "amber"
                                      }
                                    >
                                      {ret.credit.invoiceStatus === "PAID"
                                        ? d.invoices.statusPaid
                                        : ret.credit.invoiceStatus === "CANCELLED"
                                          ? d.invoices.statusCancelled
                                          : d.invoices.statusIssued}
                                    </Badge>
                                  </span>
                                  <span>
                                    {d.returns.creditInvoiceTotal} :{" "}
                                    <strong>
                                      {formatMoney(locale, ret.credit.invoiceTotalTtc)}
                                    </strong>
                                  </span>
                                  <span>
                                    {d.returns.creditThisReturn} :{" "}
                                    <strong>
                                      {formatMoney(locale, ret.credit.creditAmountTtc)}
                                    </strong>
                                  </span>
                                  <span>
                                    {d.returns.creditTotal} :{" "}
                                    <strong>
                                      {formatMoney(locale, ret.credit.totalCreditsTtc)}
                                    </strong>
                                  </span>
                                  <span>
                                    {d.returns.creditRemaining} :{" "}
                                    <strong>
                                      {formatMoney(locale, ret.credit.remainingBalanceTtc)}
                                    </strong>
                                  </span>
                                  {ret.credit.excessCreditTtc > 0 ? (
                                    <span className="credit-excess">
                                      {d.returns.creditExcess} :{" "}
                                      <strong>
                                        {formatMoney(locale, ret.credit.excessCreditTtc)}
                                      </strong>
                                    </span>
                                  ) : null}
                                </div>
                              ) : (
                                <p className="muted-text">{d.returns.creditNoInvoice}</p>
                              )}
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
    </div>
  );
}
