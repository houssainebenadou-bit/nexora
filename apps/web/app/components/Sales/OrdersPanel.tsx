/** Sales section panel (split from Sales.tsx); receives the
 * useSales return value as `s` and renders verbatim JSX. */
import { Ban, ChevronDown, ChevronUp, Download, FileText, Plus, Trash2, Truck, Undo2 } from "lucide-react";
import { formatDateTime, formatMoney, formatNumber } from "../../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel } from "../ui";
import { warehouseQty } from "../Warehouses";
import { newLine } from "./model";
import type { useSales } from "./useSales";

export default function OrdersPanel({ s }: { s: ReturnType<typeof useSales> }) {
  const {
    d,
    locale,
    role,
    organizationId,
    notify,
    onNavigate,
    onOpenCustomer,
    onCreateReturn,
    online,
    write,
    manage,
    orders,
    setOrders,
    customers,
    setCustomers,
    products,
    setProducts,
    warehouses,
    setWarehouses,
    warehouseId,
    setWarehouseId,
    invoicesByOrder,
    setInvoicesByOrder,
    invoiceBusyId,
    setInvoiceBusyId,
    invoiceDueDate,
    setInvoiceDueDate,
    invoiceError,
    setInvoiceError,
    deliveryNotesByOrder,
    setDeliveryNotesByOrder,
    deliveryNoteBusyId,
    setDeliveryNoteBusyId,
    deliveryNoteError,
    setDeliveryNoteError,
    loading,
    setLoading,
    error,
    setError,
    statusFilter,
    setStatusFilter,
    expandedId,
    setExpandedId,
    cancellingId,
    setCancellingId,
    formOpen,
    setFormOpen,
    customerId,
    setCustomerId,
    promoCode,
    setPromoCode,
    lines,
    setLines,
    idempotencyKey,
    setIdempotencyKey,
    submitting,
    setSubmitting,
    formError,
    setFormError,
    offlineMode,
    setOfflineMode,
    cachedAt,
    setCachedAt,
    promos,
    setPromos,
    allCustomers,
    setAllCustomers,
    promoFormOpen,
    setPromoFormOpen,
    editingPromo,
    setEditingPromo,
    promoForm,
    setPromoForm,
    promoFormError,
    setPromoFormError,
    promoSaving,
    setPromoSaving,
    load,
    loadInvoices,
    loadDeliveryNotes,
    loadPromos,
    productById,
    estimatedTotal,
    estimatedDiscount,
    openForm,
    submitOrder,
    cancelOrder,
    generateInvoice,
    generateDeliveryNote,
    exportOrders,
    openPromoCreate,
    openPromoEdit,
    submitPromo,
    deletePromo,
    customerNameById,
  } = s;
  return (
    <>
      <Panel
        title={d.sales.ordersTitle}
        action={
          <div className="toolbar-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={exportOrders}
              disabled={orders.length === 0}
            >
              <Download size={15} aria-hidden /> {d.sales.exportOrders}
            </button>
            {write ? (
              <button type="button" className="btn btn-primary" onClick={openForm}>
                <Plus size={15} aria-hidden /> {d.sales.newOrder}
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
            aria-label={d.sales.statusFilter}
          >
            <option value="">{d.sales.allStatuses}</option>
            <option value="CONFIRMED">{d.sales.confirmed}</option>
            <option value="CANCELLED">{d.sales.cancelled}</option>
          </select>
        </div>

        {formOpen && write ? (
          <form className="form-card" onSubmit={submitOrder}>
            <h3>{d.sales.newOrder}</h3>
            {formError ? <ErrorBanner message={formError} /> : null}
            {customers.length === 0 ? <div className="banner banner-info">{d.sales.noCustomers}</div> : null}
            {products.length === 0 ? <div className="banner banner-info">{d.sales.noProducts}</div> : null}
            <Field label={d.sales.customer} required>
              <select
                className="input"
                required
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">{d.sales.selectCustomer}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.email ? ` — ${c.email}` : ""}
                    {(c.discountPercent ?? 0) > 0
                      ? ` · -${c.discountPercent}%`
                      : ""}
                  </option>
                ))}
              </select>
            </Field>

            {warehouses.length > 0 ? (
              <Field label={d.sales.warehouse}>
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

            <Field label={d.sales.promoCode} hint={d.common.optional}>
              <input
                className="input"
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                placeholder={d.sales.promoCodePlaceholder}
                autoComplete="off"
              />
            </Field>
            {estimatedDiscount.invalidCode ? (
              <div className="banner banner-info" role="status">
                {d.sales.promoNotApplicable}
              </div>
            ) : null}

            <div className="order-lines">
              {lines.map((line) => {
                const product = productById.get(line.productId);
                const qty = Number(line.quantity);
                const lineTotal =
                  product && Number.isFinite(qty) && qty > 0 ? product.unitPrice * qty : 0;
                return (
                  <div key={line.key} className="order-line">
                    <select
                      className="input"
                      required
                      value={line.productId}
                      aria-label={d.sales.selectProduct}
                      onChange={(e) =>
                        setLines(
                          lines.map((l) =>
                            l.key === line.key ? { ...l, productId: e.target.value } : l,
                          ),
                        )
                      }
                    >
                      <option value="">{d.sales.selectProduct}</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.sku}) — {formatMoney(locale, p.unitPrice)} ·{" "}
                          {formatNumber(
                            locale,
                            warehouseId ? (warehouseQty(p, warehouseId) ?? p.stock) : p.stock,
                          )}{" "}
                          {d.sales.availableStock}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input order-line-qty"
                      required
                      type="number"
                      min="1"
                      step="1"
                      value={line.quantity}
                      aria-label={d.common.quantity}
                      onChange={(e) =>
                        setLines(
                          lines.map((l) =>
                            l.key === line.key ? { ...l, quantity: e.target.value } : l,
                          ),
                        )
                      }
                    />
                    <span className="order-line-total">{formatMoney(locale, lineTotal)}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small btn-danger-ghost"
                      onClick={() => setLines(lines.filter((l) => l.key !== line.key))}
                      disabled={lines.length <= 1}
                      aria-label={d.sales.removeLine}
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="order-form-footer">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setLines([...lines, newLine()])}
              >
                <Plus size={15} aria-hidden /> {d.sales.addLine}
              </button>
              <span className="estimated-total">
                {estimatedDiscount.amount > 0 ? (
                  <>
                    {d.sales.subtotalHt} : {formatMoney(locale, estimatedTotal)}
                    {" · "}
                    {d.sales.discount}
                    {estimatedDiscount.label
                      ? ` (${estimatedDiscount.label})`
                      : ""}{" "}
                    : -{formatMoney(locale, estimatedDiscount.amount)}
                    {" · "}
                  </>
                ) : null}
                {d.sales.estimatedTotal} :{" "}
                <strong>
                  {formatMoney(locale, estimatedTotal - estimatedDiscount.amount)}
                </strong>
              </span>
            </div>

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
                disabled={submitting || customers.length === 0 || products.length === 0}
              >
                {submitting
                  ? d.sales.submittingOrder
                  : offlineMode || !online
                    ? d.sales.submitOrderOffline
                    : d.sales.submitOrder}
              </button>
            </div>
          </form>
        ) : null}

        {loading && orders.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : orders.length === 0 ? (
          <EmptyState message={d.sales.empty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.date}</th>
                  <th>{d.sales.customer}</th>
                  <th className="num">{d.sales.itemsCount}</th>
                  <th className="num">{d.common.total}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const expanded = expandedId === o.id;
                  return [
                    <tr key={o.id}>
                      <td>{formatDateTime(locale, o.createdAt)}</td>
                      <td>
                        {onOpenCustomer && o.customerId ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => onOpenCustomer(o.customerId)}
                            aria-label={`${d.sales.viewCustomer360} — ${o.customerName}`}
                          >
                            {o.customerName}
                          </button>
                        ) : (
                          o.customerName
                        )}
                      </td>
                      <td className="num">
                        {formatNumber(
                          locale,
                          o.items.reduce((sum, i) => sum + i.quantity, 0),
                        )}
                      </td>
                      <td className="num">
                        {formatMoney(locale, o.total)}
                        {(o.discountTotal ?? 0) > 0 ? (
                          <>
                            {" "}
                            <Badge tone="gold">
                              -{formatMoney(locale, o.discountTotal)}
                            </Badge>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={o.status === "CONFIRMED" ? "green" : "red"}>
                          {o.status === "CONFIRMED" ? d.sales.confirmed : d.sales.cancelled}
                        </Badge>
                      </td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => setExpandedId(expanded ? null : o.id)}
                            aria-expanded={expanded}
                          >
                            {expanded ? (
                              <ChevronUp size={14} aria-hidden />
                            ) : (
                              <ChevronDown size={14} aria-hidden />
                            )}
                            {expanded ? d.sales.hideDetail : d.sales.showDetail}
                          </button>
                          {write && o.status === "CONFIRMED" && onCreateReturn ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => onCreateReturn(o.id)}
                            >
                              <Undo2 size={14} aria-hidden /> {d.sales.createReturn}
                            </button>
                          ) : null}
                          {manage && o.status === "CONFIRMED" ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void cancelOrder(o)}
                              disabled={cancellingId === o.id}
                            >
                              <Ban size={14} aria-hidden /> {d.sales.cancelOrder}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>,
                    expanded ? (
                      <tr key={`${o.id}-detail`} className="detail-row">
                        <td colSpan={6}>
                          <div className="order-detail">
                            <h4>
                              {d.sales.orderDetail} · {d.sales.orderRef} {o.id.slice(0, 8)}
                            </h4>
                            <table className="table table-inner">
                              <thead>
                                <tr>
                                  <th>{d.common.name}</th>
                                  <th>{d.inventory.sku}</th>
                                  <th className="num">{d.inventory.unitPrice}</th>
                                  <th className="num">{d.common.quantity}</th>
                                  <th className="num">{d.sales.lineTotal}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {o.items.map((item) => (
                                  <tr key={item.id}>
                                    <td>{item.productName}</td>
                                    <td className="mono">{item.sku}</td>
                                    <td className="num">{formatMoney(locale, item.unitPrice)}</td>
                                    <td className="num">{formatNumber(locale, item.quantity)}</td>
                                    <td className="num">{formatMoney(locale, item.lineTotal)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <div className="invoice-totals">
                              {(o.discountTotal ?? 0) > 0 ? (
                                <>
                                  <span>
                                    {d.sales.subtotalHt} :{" "}
                                    <strong>
                                      {formatMoney(
                                        locale,
                                        o.subtotal ?? o.total + (o.discountTotal ?? 0),
                                      )}
                                    </strong>
                                  </span>
                                  <span>
                                    {d.sales.discount}
                                    {o.discountLabel ? ` (${o.discountLabel})` : ""} :{" "}
                                    <strong>
                                      -{formatMoney(locale, o.discountTotal)}
                                    </strong>
                                  </span>
                                </>
                              ) : null}
                              <span>
                                {d.common.total} :{" "}
                                <strong>{formatMoney(locale, o.total)}</strong>
                              </span>
                            </div>
                            {o.status === "CONFIRMED" ? (
                              <>
                              <div className="invoice-actions">
                                {invoiceError ? <ErrorBanner message={invoiceError} /> : null}
                                {invoicesByOrder.has(o.id) ? (
                                  <>
                                    <Badge tone="gold">
                                      {d.sales.invoiceExists}{" "}
                                      {invoicesByOrder.get(o.id)?.number}
                                    </Badge>
                                    {onNavigate ? (
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-small"
                                        onClick={() => onNavigate("invoices")}
                                      >
                                        <FileText size={14} aria-hidden /> {d.sales.viewInvoices}
                                      </button>
                                    ) : null}
                                  </>
                                ) : write ? (
                                  <>
                                    <Field label={d.sales.invoiceDueDate}>
                                      <input
                                        className="input select-inline"
                                        type="date"
                                        value={invoiceDueDate}
                                        onChange={(e) => setInvoiceDueDate(e.target.value)}
                                      />
                                    </Field>
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-small"
                                      onClick={() => void generateInvoice(o)}
                                      disabled={invoiceBusyId === o.id}
                                    >
                                      <FileText size={14} aria-hidden />
                                      {invoiceBusyId === o.id
                                        ? d.sales.generatingInvoice
                                        : d.sales.generateInvoice}
                                    </button>
                                  </>
                                ) : null}
                              </div>
                              <div className="invoice-actions">
                                {deliveryNoteError ? (
                                  <ErrorBanner message={deliveryNoteError} />
                                ) : null}
                                {deliveryNotesByOrder.has(o.id) ? (
                                  <>
                                    <Badge tone="gold">
                                      {d.sales.deliveryNoteExists}{" "}
                                      {deliveryNotesByOrder.get(o.id)?.number}
                                    </Badge>
                                    {onNavigate ? (
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-small"
                                        onClick={() => onNavigate("invoices")}
                                      >
                                        <Truck size={14} aria-hidden />{" "}
                                        {d.sales.viewDeliveryNotes}
                                      </button>
                                    ) : null}
                                  </>
                                ) : write ? (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-small"
                                    onClick={() => void generateDeliveryNote(o)}
                                    disabled={deliveryNoteBusyId === o.id}
                                  >
                                    <Truck size={14} aria-hidden />
                                    {deliveryNoteBusyId === o.id
                                      ? d.sales.generatingDeliveryNote
                                      : d.sales.generateDeliveryNote}
                                  </button>
                                ) : null}
                              </div>
                              </>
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
    </>
  );
}
