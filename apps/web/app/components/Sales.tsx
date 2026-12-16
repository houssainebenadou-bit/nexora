"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Ban, ChevronDown, ChevronUp, Download, FileText, Pencil, Plus, Trash2, Truck, Undo2 } from "lucide-react";
import {
  ApiError,
  api,
  canManage,
  canWrite,
  errorMessage,
  type Customer,
  type DeliveryNote,
  type Invoice,
  type Order,
  type Product,
  type PromoCode,
  type Warehouse,
} from "../lib/api";
import { datedFilename, downloadCsv, toCsv } from "../lib/csv";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";
import { warehouseQty } from "./Warehouses";
import {
  enqueue,
  isOnline,
  loadCatalogue,
  saveCatalogue,
  type QueuedOrder,
} from "../lib/offline";
import { OfflineQueuePanel, useOnline } from "./Offline";

interface OrderLine {
  key: string;
  productId: string;
  quantity: string;
}

function newLine(): OrderLine {
  return { key: crypto.randomUUID(), productId: "", quantity: "1" };
}

interface PromoForm {
  code: string;
  type: "PERCENT" | "FIXED";
  value: string;
  minSubtotalHt: string;
  maxUses: string;
  validFrom: string;
  validUntil: string;
  customerId: string;
  active: boolean;
}

const EMPTY_PROMO_FORM: PromoForm = {
  code: "",
  type: "PERCENT",
  value: "",
  minSubtotalHt: "",
  maxUses: "",
  validFrom: "",
  validUntil: "",
  customerId: "",
  active: true,
};

export default function Sales({
  d,
  locale,
  role,
  organizationId,
  notify,
  onNavigate,
  onOpenCustomer,
  onCreateReturn,
}: SectionProps) {
  const online = useOnline();
  const write = canWrite(role);
  const manage = canManage(role);

  const [orders, setOrders] = useState<Order[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [invoicesByOrder, setInvoicesByOrder] = useState<Map<string, Invoice>>(new Map());
  const [invoiceBusyId, setInvoiceBusyId] = useState<string | null>(null);
  const [invoiceDueDate, setInvoiceDueDate] = useState("");
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [deliveryNotesByOrder, setDeliveryNotesByOrder] = useState<
    Map<string, DeliveryNote>
  >(new Map());
  const [deliveryNoteBusyId, setDeliveryNoteBusyId] = useState<string | null>(null);
  const [deliveryNoteError, setDeliveryNoteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"" | "CONFIRMED" | "CANCELLED">("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [lines, setLines] = useState<OrderLine[]>([newLine()]);
  // One idempotency key per form instance: regenerated after a successful
  // order (or when the form is reopened), kept across retries of the same
  // submission so a double submit cannot create two orders.
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Offline selling (round 4): catalogue served from the IndexedDB cache.
  const [offlineMode, setOfflineMode] = useState(false);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  // Promo codes (MEMBER+ read, ADMIN+ write) + customer names incl.
  // archived, for the promo restriction column.
  const [promos, setPromos] = useState<PromoCode[]>([]);
  const [allCustomers, setAllCustomers] = useState<Customer[]>([]);
  const [promoFormOpen, setPromoFormOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState<PromoCode | null>(null);
  const [promoForm, setPromoForm] = useState<PromoForm>(EMPTY_PROMO_FORM);
  const [promoFormError, setPromoFormError] = useState<string | null>(null);
  const [promoSaving, setPromoSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [orderRows, customerRows, productRows] = await Promise.all([
        api.orders(statusFilter || undefined),
        api.customers(),
        api.products(),
      ]);
      setOrders(orderRows);
      setAllCustomers(customerRows);
      const activeCustomers = customerRows.filter((c) => !c.archivedAt);
      const activeProducts = productRows.filter((p) => !p.archivedAt);
      setCustomers(activeCustomers);
      setProducts(activeProducts);
      setOfflineMode(false);
      setCachedAt(null);
      // Warehouses + existing invoices are additive: failures must not
      // break the sales screen (older backend / role restrictions).
      let warehouseRows: Warehouse[] = [];
      try {
        warehouseRows = (await api.warehouses()).filter((w) => !w.archivedAt);
        setWarehouses(warehouseRows);
        setWarehouseId(
          (prev) => prev || warehouseRows.find((w) => w.isDefault)?.id || warehouseRows[0]?.id || "",
        );
      } catch {
        setWarehouses([]);
      }
      // Refresh the offline snapshot with what we just loaded.
      void saveCatalogue({
        organizationId,
        products: activeProducts,
        customers: activeCustomers,
        warehouses: warehouseRows,
      });
      await loadInvoices();
      await loadDeliveryNotes();
      await loadPromos();
    } catch (err) {
      // Network failure: fall back to the cached catalogue so selling can
      // continue offline (orders queue and sync later). Orders/invoices
      // history is not cached, so those lists stay empty offline.
      const cached =
        err instanceof ApiError && err.isNetwork ? await loadCatalogue() : null;
      if (cached && cached.organizationId === organizationId) {
        setOrders([]);
        setCustomers(cached.customers);
        setProducts(cached.products);
        setWarehouses(cached.warehouses);
        setWarehouseId(
          (prev) =>
            prev || cached.warehouses.find((w) => w.isDefault)?.id || cached.warehouses[0]?.id || "",
        );
        setOfflineMode(true);
        setCachedAt(cached.syncedAt);
        setError(null);
      } else {
        setError(errorMessage(err, d));
      }
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  const loadInvoices = useCallback(async () => {
    try {
      const rows = await api.invoices();
      const map = new Map<string, Invoice>();
      for (const inv of rows) {
        if (inv.status !== "CANCELLED" && inv.orderId) map.set(inv.orderId, inv);
      }
      setInvoicesByOrder(map);
    } catch {
      setInvoicesByOrder(new Map());
    }
  }, []);

  const loadDeliveryNotes = useCallback(async () => {
    try {
      const rows = await api.deliveryNotes();
      const map = new Map<string, DeliveryNote>();
      for (const note of rows) {
        if (note.status !== "CANCELLED" && note.orderId) map.set(note.orderId, note);
      }
      setDeliveryNotesByOrder(map);
    } catch {
      setDeliveryNotesByOrder(new Map());
    }
  }, []);

  const loadPromos = useCallback(async () => {
    try {
      setPromos(await api.promos());
    } catch {
      // VIEWER (403) or older backend: promo UI simply stays empty.
      setPromos([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const estimatedTotal = useMemo(
    () =>
      lines.reduce((sum, line) => {
        const product = productById.get(line.productId);
        const qty = Number(line.quantity);
        if (!product || !Number.isFinite(qty) || qty <= 0) return sum;
        return sum + product.unitPrice * qty;
      }, 0),
    [lines, productById],
  );

  // Discount estimate mirroring the server rules (promo code wins,
  // else customer discountPercent; HT, capped at the subtotal). The
  // server stays authoritative: an inapplicable code is rejected
  // with a PROMO_* error on submit.
  const estimatedDiscount = useMemo(() => {
    const code = promoCode.trim().toUpperCase();
    if (code) {
      const promo = promos.find((p) => p.code === code);
      const now = Date.now();
      const applicable =
        promo !== undefined &&
        promo.active &&
        (!promo.validFrom || new Date(promo.validFrom).getTime() <= now) &&
        (!promo.validUntil || new Date(promo.validUntil).getTime() >= now) &&
        (promo.minSubtotalHt === null || estimatedTotal >= promo.minSubtotalHt) &&
        (!promo.customerId || promo.customerId === customerId) &&
        (promo.maxUses === null || promo.usedCount < promo.maxUses);
      if (!promo || !applicable) {
        return { amount: 0, label: null as string | null, invalidCode: true };
      }
      const amount =
        promo.type === "PERCENT"
          ? Math.min(estimatedTotal, (estimatedTotal * promo.value) / 100)
          : Math.min(estimatedTotal, promo.value);
      return {
        amount,
        label:
          promo.type === "PERCENT"
            ? `${promo.code} (-${promo.value}%)`
            : `${promo.code} (-${formatMoney(locale, promo.value)})`,
        invalidCode: false,
      };
    }
    const customer = customers.find((c) => c.id === customerId);
    const pct = customer?.discountPercent ?? 0;
    if (pct > 0) {
      return {
        amount: Math.min(estimatedTotal, (estimatedTotal * pct) / 100),
        label: `${d.sales.customerDiscount} (-${pct}%)`,
        invalidCode: false,
      };
    }
    return { amount: 0, label: null as string | null, invalidCode: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promoCode, promos, estimatedTotal, customerId, customers, locale]);

  function openForm() {
    setCustomerId("");
    setPromoCode("");
    setLines([newLine()]);
    setIdempotencyKey(crypto.randomUUID());
    setFormError(null);
    setFormOpen(true);
  }

  async function submitOrder(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    // Merge duplicate product lines into a single quantity per product.
    const merged = new Map<string, number>();
    for (const line of lines) {
      const qty = Number(line.quantity);
      if (!line.productId || !Number.isInteger(qty) || qty <= 0) continue;
      merged.set(line.productId, (merged.get(line.productId) ?? 0) + qty);
    }
    if (!customerId || merged.size === 0) {
      setFormError(d.sales.needCustomerAndLine);
      return;
    }
    // A promo code can only be claimed online (usedCount/maxUses are
    // server-side); queueing it offline would silently drop the
    // discount at sync time. Customer pricing needs no code and is
    // applied by the server when the queued order syncs.
    if (promoCode.trim() && (offlineMode || !isOnline())) {
      setFormError(d.sales.promoOfflineNotSupported);
      return;
    }
    const items = [...merged.entries()].map(([productId, quantity]) => ({
      productId,
      quantity,
    }));
    // Queue instead of sending when offline. The queued entry reuses this
    // form's idempotency key, so replaying it can never duplicate the order
    // even if the original request secretly reached the server.
    const queueOffline = async () => {
      const customer = customers.find((c) => c.id === customerId);
      const warehouse = warehouses.find((w) => w.id === warehouseId);
      const queued: QueuedOrder = {
        kind: "order",
        id: idempotencyKey,
        organizationId,
        createdAt: new Date().toISOString(),
        status: "pending",
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
        customerId,
        customerName: customer?.name ?? "",
        warehouseId: warehouseId || null,
        warehouseName: warehouse?.name ?? null,
        items: items.map((i) => {
          const product = productById.get(i.productId);
          return {
            productId: i.productId,
            productName: product?.name ?? i.productId,
            sku: product?.sku ?? "",
            quantity: i.quantity,
            unitPrice: product?.unitPrice ?? 0,
          };
        }),
        estimatedTotal,
      };
      await enqueue(queued);
      notify(d.sales.offlineOrderQueued);
      setFormOpen(false);
      setIdempotencyKey(crypto.randomUUID());
    };
    setSubmitting(true);
    setFormError(null);
    try {
      if (offlineMode || !isOnline()) {
        await queueOffline();
        return;
      }
      await api.createOrder({
        customerId,
        items,
        idempotencyKey,
        warehouseId: warehouseId || undefined,
        promoCode: promoCode.trim() || undefined,
      });
      notify(d.sales.orderCreated);
      setPromoCode("");
      setFormOpen(false);
      setIdempotencyKey(crypto.randomUUID());
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.isNetwork && !promoCode.trim()) {
        // Connection lost mid-submit: queue with the same idempotency key.
        // With a promo code we never queue (see above): the same key
        // can be resubmitted online and replays safely if the first
        // attempt actually reached the server.
        try {
          await queueOffline();
        } catch {
          setFormError(errorMessage(err, d));
        }
      } else if (err instanceof ApiError && err.isNetwork) {
        setFormError(d.sales.promoOfflineNotSupported);
      } else {
        // Server errors (including insufficient stock) are shown verbatim.
        setFormError(errorMessage(err, d));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelOrder(order: Order) {
    if (cancellingId) return;
    if (!window.confirm(d.sales.confirmCancelOrder)) return;
    setCancellingId(order.id);
    try {
      await api.cancelOrder(order.id);
      notify(d.sales.orderCancelled);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setCancellingId(null);
    }
  }

  async function generateInvoice(order: Order) {
    if (invoiceBusyId) return;
    setInvoiceBusyId(order.id);
    setInvoiceError(null);
    try {
      const invoice = await api.createInvoice({
        orderId: order.id,
        dueDate: invoiceDueDate || undefined,
      });
      notify(`${d.sales.invoiceGenerated} ${invoice.number}`);
      setInvoiceDueDate("");
      await loadInvoices();
    } catch (err) {
      // 409 = an active invoice already exists for this order; surface the
      // server message and refresh the known invoices.
      setInvoiceError(errorMessage(err, d));
      await loadInvoices();
    } finally {
      setInvoiceBusyId(null);
    }
  }

  async function generateDeliveryNote(order: Order) {
    if (deliveryNoteBusyId) return;
    setDeliveryNoteBusyId(order.id);
    setDeliveryNoteError(null);
    try {
      const note = await api.createDeliveryNote(order.id);
      notify(`${d.sales.deliveryNoteGenerated} ${note.number}`);
      await loadDeliveryNotes();
    } catch (err) {
      // e.g. an active delivery note already exists for this order; surface
      // the server message and refresh the known delivery notes.
      setDeliveryNoteError(errorMessage(err, d));
      await loadDeliveryNotes();
    } finally {
      setDeliveryNoteBusyId(null);
    }
  }

  function exportOrders() {
    const csv = toCsv(
      [
        "orderId",
        "createdAt",
        "customerName",
        "status",
        "itemsCount",
        "subtotal",
        "discountTotal",
        "discountLabel",
        "total",
        "items",
      ],
      orders.map((o) => [
        o.id,
        o.createdAt,
        o.customerName,
        o.status,
        o.items.reduce((sum, i) => sum + i.quantity, 0),
        o.subtotal ?? o.total + (o.discountTotal ?? 0),
        o.discountTotal ?? 0,
        o.discountLabel ?? "",
        o.total,
        o.items.map((i) => `${i.productName} (${i.sku}) x${i.quantity}`).join("; "),
      ]),
    );
    downloadCsv(datedFilename("nexora-orders"), csv);
  }

  function openPromoCreate() {
    setEditingPromo(null);
    setPromoForm(EMPTY_PROMO_FORM);
    setPromoFormError(null);
    setPromoFormOpen(true);
  }

  function openPromoEdit(promo: PromoCode) {
    setEditingPromo(promo);
    setPromoForm({
      code: promo.code,
      type: promo.type,
      value: String(promo.value),
      minSubtotalHt: promo.minSubtotalHt === null ? "" : String(promo.minSubtotalHt),
      maxUses: promo.maxUses === null ? "" : String(promo.maxUses),
      validFrom: promo.validFrom ? promo.validFrom.slice(0, 10) : "",
      validUntil: promo.validUntil ? promo.validUntil.slice(0, 10) : "",
      customerId: promo.customerId ?? "",
      active: promo.active,
    });
    setPromoFormError(null);
    setPromoFormOpen(true);
  }

  async function submitPromo(e: FormEvent) {
    e.preventDefault();
    if (promoSaving) return;
    const value = Number(promoForm.value);
    if (!promoForm.code.trim() || !Number.isFinite(value)) {
      setPromoFormError(d.sales.promoInvalidForm);
      return;
    }
    // Date inputs are days: validFrom starts at 00:00 UTC, validUntil
    // covers the whole chosen day (23:59:59.999 UTC).
    const payload = {
      code: promoForm.code.trim().toUpperCase(),
      type: promoForm.type,
      value,
      minSubtotalHt:
        promoForm.minSubtotalHt.trim() === ""
          ? null
          : Number(promoForm.minSubtotalHt),
      maxUses:
        promoForm.maxUses.trim() === "" ? null : Number(promoForm.maxUses),
      validFrom: promoForm.validFrom
        ? `${promoForm.validFrom}T00:00:00.000Z`
        : null,
      validUntil: promoForm.validUntil
        ? `${promoForm.validUntil}T23:59:59.999Z`
        : null,
      customerId: promoForm.customerId || null,
      active: promoForm.active,
    };
    setPromoSaving(true);
    setPromoFormError(null);
    try {
      if (editingPromo) {
        await api.updatePromo(editingPromo.id, payload);
        notify(d.sales.promoUpdated);
      } else {
        await api.createPromo(payload);
        notify(d.sales.promoCreated);
      }
      setPromoFormOpen(false);
      setEditingPromo(null);
      await loadPromos();
    } catch (err) {
      setPromoFormError(errorMessage(err, d));
    } finally {
      setPromoSaving(false);
    }
  }

  async function deletePromo(promo: PromoCode) {
    if (!window.confirm(d.sales.confirmDeletePromo.replace("{code}", promo.code))) {
      return;
    }
    try {
      await api.deletePromo(promo.id);
      notify(d.sales.promoDeleted);
      await loadPromos();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  const customerNameById = useMemo(
    () => new Map(allCustomers.map((c) => [c.id, c.name])),
    [allCustomers],
  );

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
    </div>
  );
}
