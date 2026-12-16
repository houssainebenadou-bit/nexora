"use client";

/** Sales section: composition only. State/handlers live in
 * ./useSales, types/helpers in ./model, panels in sibling
 * files. Split from the original Sales.tsx without behaviour
 * change; the default export and props are unchanged. */
import { formatDateTime } from "../../lib/format";
import { ErrorBanner, type SectionProps } from "../ui";
import { OfflineQueuePanel } from "../Offline";
import { useSales } from "./useSales";
import OrdersPanel from "./OrdersPanel";
import PromosPanel from "./PromosPanel";

export default function Sales(props: SectionProps) {
  const s = useSales(props);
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
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}
      {error ? (
        <ErrorBanner
          message={`${d.sales.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}
      {offlineMode || !online ? (
        <div className="banner banner-info" role="status">
          {d.sales.offlineSelling}
          {cachedAt
            ? ` ${d.sales.cachedCatalogue.replace("{date}", formatDateTime(locale, cachedAt))}`
            : ""}
        </div>
      ) : null}
      <OfflineQueuePanel
        d={d}
        locale={locale}
        organizationId={organizationId}
        notify={notify}
        onChanged={() => void load()}
      />

      <OrdersPanel s={s} />

      <PromosPanel s={s} />
    </div>
  );
}
