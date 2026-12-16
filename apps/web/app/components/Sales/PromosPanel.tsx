/** Sales section panel (split from Sales.tsx); receives the
 * useSales return value as `s` and renders verbatim JSX. */
import { Pencil, Plus, Trash2 } from "lucide-react";
import { formatDate, formatMoney, formatNumber } from "../../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Panel } from "../ui";
import { type PromoForm } from "./model";
import type { useSales } from "./useSales";

export default function PromosPanel({ s }: { s: ReturnType<typeof useSales> }) {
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
      {write ? (
        <Panel
          title={d.sales.promosTitle}
          action={
            manage ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={openPromoCreate}
              >
                <Plus size={15} aria-hidden /> {d.sales.newPromo}
              </button>
            ) : undefined
          }
        >
          {promoFormOpen && manage ? (
            <form className="form-card" onSubmit={submitPromo}>
              <h3>{editingPromo ? d.sales.editPromo : d.sales.newPromo}</h3>
              {promoFormError ? <ErrorBanner message={promoFormError} /> : null}
              <div className="form-grid">
                <Field label={d.sales.promoCode} required>
                  <input
                    className="input"
                    required
                    value={promoForm.code}
                    onChange={(e) =>
                      setPromoForm({
                        ...promoForm,
                        code: e.target.value.toUpperCase(),
                      })
                    }
                    placeholder={d.sales.promoCodePlaceholder}
                    autoComplete="off"
                  />
                </Field>
                <Field label={d.sales.promoType} required>
                  <select
                    className="input"
                    value={promoForm.type}
                    onChange={(e) =>
                      setPromoForm({
                        ...promoForm,
                        type: e.target.value as PromoForm["type"],
                      })
                    }
                  >
                    <option value="PERCENT">{d.sales.promoTypePercent}</option>
                    <option value="FIXED">{d.sales.promoTypeFixed}</option>
                  </select>
                </Field>
                <Field
                  label={
                    promoForm.type === "PERCENT"
                      ? d.sales.promoValuePercent
                      : d.sales.promoValueFixed
                  }
                  required
                >
                  <input
                    className="input"
                    required
                    type="number"
                    min={promoForm.type === "PERCENT" ? "0" : "0.01"}
                    max={promoForm.type === "PERCENT" ? "90" : undefined}
                    step="0.01"
                    value={promoForm.value}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, value: e.target.value })
                    }
                  />
                </Field>
                <Field label={d.sales.promoMinSubtotal} hint={d.common.optional}>
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={promoForm.minSubtotalHt}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, minSubtotalHt: e.target.value })
                    }
                  />
                </Field>
                <Field label={d.sales.promoMaxUses} hint={d.common.optional}>
                  <input
                    className="input"
                    type="number"
                    min="1"
                    step="1"
                    value={promoForm.maxUses}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, maxUses: e.target.value })
                    }
                  />
                </Field>
                <Field label={d.sales.promoCustomer} hint={d.common.optional}>
                  <select
                    className="input"
                    value={promoForm.customerId}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, customerId: e.target.value })
                    }
                  >
                    <option value="">{d.sales.promoAllCustomers}</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={d.sales.promoValidFrom} hint={d.common.optional}>
                  <input
                    className="input"
                    type="date"
                    value={promoForm.validFrom}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, validFrom: e.target.value })
                    }
                  />
                </Field>
                <Field label={d.sales.promoValidUntil} hint={d.common.optional}>
                  <input
                    className="input"
                    type="date"
                    value={promoForm.validUntil}
                    onChange={(e) =>
                      setPromoForm({ ...promoForm, validUntil: e.target.value })
                    }
                  />
                </Field>
              </div>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={promoForm.active}
                  onChange={(e) =>
                    setPromoForm({ ...promoForm, active: e.target.checked })
                  }
                />
                {d.sales.promoActive}
              </label>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setPromoFormOpen(false)}
                  disabled={promoSaving}
                >
                  {d.common.cancel}
                </button>
                <button type="submit" className="btn btn-primary" disabled={promoSaving}>
                  {promoSaving
                    ? d.common.saving
                    : editingPromo
                      ? d.common.save
                      : d.common.create}
                </button>
              </div>
            </form>
          ) : null}

          {promos.length === 0 ? (
            <EmptyState message={d.sales.promosEmpty} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{d.sales.promoCode}</th>
                    <th className="num">{d.sales.discount}</th>
                    <th className="num">{d.sales.promoMinSubtotal}</th>
                    <th className="num">{d.sales.promoUses}</th>
                    <th>{d.sales.promoValidity}</th>
                    <th>{d.sales.promoCustomer}</th>
                    <th>{d.common.status}</th>
                    {manage ? (
                      <th className="actions-col">{d.common.actions}</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {promos.map((promo) => (
                    <tr key={promo.id}>
                      <td className="mono">{promo.code}</td>
                      <td className="num">
                        {promo.type === "PERCENT"
                          ? `-${promo.value}%`
                          : `-${formatMoney(locale, promo.value)}`}
                      </td>
                      <td className="num">
                        {promo.minSubtotalHt === null
                          ? "—"
                          : formatMoney(locale, promo.minSubtotalHt)}
                      </td>
                      <td className="num">
                        {formatNumber(locale, promo.usedCount)}
                        {" / "}
                        {promo.maxUses === null
                          ? "∞"
                          : formatNumber(locale, promo.maxUses)}
                      </td>
                      <td>
                        {promo.validFrom || promo.validUntil
                          ? `${promo.validFrom ? formatDate(locale, promo.validFrom) : "…"} → ${
                              promo.validUntil
                                ? formatDate(locale, promo.validUntil)
                                : "…"
                            }`
                          : "—"}
                      </td>
                      <td>
                        {promo.customerId
                          ? (customerNameById.get(promo.customerId) ?? "—")
                          : d.sales.promoAllCustomers}
                      </td>
                      <td>
                        <Badge tone={promo.active ? "green" : "muted"}>
                          {promo.active
                            ? d.inventory.statusActive
                            : d.sales.promoInactive}
                        </Badge>
                      </td>
                      {manage ? (
                        <td className="actions-col">
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => openPromoEdit(promo)}
                              aria-label={`${d.common.edit} — ${promo.code}`}
                            >
                              <Pencil size={14} aria-hidden />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void deletePromo(promo)}
                              aria-label={`${d.sales.deletePromo} — ${promo.code}`}
                            >
                              <Trash2 size={14} aria-hidden />
                            </button>
                          </div>
                        </td>
                      ) : null}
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
