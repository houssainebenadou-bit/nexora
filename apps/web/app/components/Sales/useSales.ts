/** Sales state, data loading and handlers (split from Sales.tsx).
 * The component and its section panels consume this hook's return
 * value; behaviour is unchanged from the original single file. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError, api, canManage, canWrite, errorMessage, type Customer, type DeliveryNote, type Invoice, type Order, type Product, type PromoCode, type Warehouse } from "../../lib/api";
import { datedFilename, downloadCsv, toCsv } from "../../lib/csv";
import { formatMoney } from "../../lib/format";
import { type SectionProps } from "../ui";
import { enqueue, isOnline, loadCatalogue, saveCatalogue, type QueuedOrder } from "../../lib/offline";
import { useOnline } from "../Offline";
import { type OrderLine, newLine, type PromoForm, EMPTY_PROMO_FORM } from "./model";

export function useSales(props: SectionProps) {
  const { d, locale, role, organizationId, notify, onNavigate, onOpenCustomer, onCreateReturn } = props;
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
  return {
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
  };
}
