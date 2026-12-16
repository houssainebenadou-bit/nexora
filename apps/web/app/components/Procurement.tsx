"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Archive,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  PackageCheck,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type Product,
  type PurchaseOrder,
  type PurchaseOrderStatus,
  type Supplier,
  type Warehouse,
} from "../lib/api";
import { formatDate, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";

interface PoLine {
  key: string;
  productId: string;
  quantity: string;
  unitCost: string;
}

function newLine(): PoLine {
  return { key: crypto.randomUUID(), productId: "", quantity: "1", unitCost: "" };
}

function poStatusLabel(d: SectionProps["d"], status: PurchaseOrderStatus): string {
  switch (status) {
    case "PENDING_APPROVAL":
      return d.procurement.statusPending;
    case "APPROVED":
      return d.procurement.statusApproved;
    case "PARTIALLY_RECEIVED":
      return d.procurement.statusPartiallyReceived;
    case "RECEIVED":
      return d.procurement.statusReceived;
    case "CANCELLED":
      return d.procurement.statusCancelled;
    default:
      return d.procurement.statusDraft;
  }
}

function poStatusTone(status: PurchaseOrderStatus): "gold" | "green" | "red" | "amber" | "muted" {
  switch (status) {
    case "APPROVED":
    case "RECEIVED":
      return "green";
    case "PENDING_APPROVAL":
    case "PARTIALLY_RECEIVED":
      return "amber";
    case "CANCELLED":
      return "red";
    default:
      return "muted";
  }
}

export default function Procurement({ d, locale, role, notify }: SectionProps) {
  const write = canWrite(role);
  const manage = canManage(role);

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showArchivedSuppliers, setShowArchivedSuppliers] = useState(false);

  // supplier form
  const [supplierFormOpen, setSupplierFormOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supplierForm, setSupplierForm] = useState({ name: "", email: "", phone: "", address: "", ice: "" });
  const [supplierError, setSupplierError] = useState<string | null>(null);
  const [supplierSaving, setSupplierSaving] = useState(false);

  // PO form
  const [poFormOpen, setPoFormOpen] = useState(false);
  const [editingPo, setEditingPo] = useState<PurchaseOrder | null>(null);
  const [poSupplierId, setPoSupplierId] = useState("");
  const [poLines, setPoLines] = useState<PoLine[]>([newLine()]);
  const [poError, setPoError] = useState<string | null>(null);
  const [poSaving, setPoSaving] = useState(false);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // receiving
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [receiveWarehouseId, setReceiveWarehouseId] = useState("");
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [receiveLot, setReceiveLot] = useState<
    Record<string, { lotNumber: string; expiryDate: string }>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [supplierRows, poRows, productRows] = await Promise.all([
        api.suppliers(),
        api.purchaseOrders(),
        api.products(),
      ]);
      setSuppliers(supplierRows);
      setOrders(poRows);
      setProducts(productRows.filter((p) => !p.archivedAt));
      try {
        setWarehouses((await api.warehouses()).filter((w) => !w.archivedAt));
      } catch {
        setWarehouses([]);
      }
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeSuppliers = suppliers.filter((s) => !s.archivedAt);
  const visibleSuppliers = suppliers.filter((s) => showArchivedSuppliers || !s.archivedAt);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const poTotal = useMemo(
    () =>
      poLines.reduce((sum, l) => {
        const qty = Number(l.quantity);
        const cost = Number(l.unitCost.replace(",", "."));
        return Number.isFinite(qty) && Number.isFinite(cost) && qty > 0 && cost >= 0
          ? sum + qty * cost
          : sum;
      }, 0),
    [poLines],
  );

  /* ------------------------------------------------------------ suppliers */
  function openSupplierCreate() {
    setEditingSupplier(null);
    setSupplierForm({ name: "", email: "", phone: "", address: "", ice: "" });
    setSupplierError(null);
    setSupplierFormOpen(true);
  }
  function openSupplierEdit(s: Supplier) {
    setEditingSupplier(s);
    setSupplierForm({
      name: s.name,
      email: s.email ?? "",
      phone: s.phone ?? "",
      address: s.address ?? "",
      ice: s.ice ?? "",
    });
    setSupplierError(null);
    setSupplierFormOpen(true);
  }
  async function submitSupplier(e: FormEvent) {
    e.preventDefault();
    if (supplierSaving) return;
    setSupplierSaving(true);
    setSupplierError(null);
    const input = {
      name: supplierForm.name.trim(),
      email: supplierForm.email.trim() || undefined,
      phone: supplierForm.phone.trim() || undefined,
      address: supplierForm.address.trim() || undefined,
      ice: supplierForm.ice.trim() || undefined,
    };
    try {
      if (editingSupplier) {
        await api.updateSupplier(editingSupplier.id, input);
        notify(d.procurement.supplierUpdated);
      } else {
        await api.createSupplier(input);
        notify(d.procurement.supplierCreated);
      }
      setSupplierFormOpen(false);
      await load();
    } catch (err) {
      setSupplierError(errorMessage(err, d));
    } finally {
      setSupplierSaving(false);
    }
  }
  async function archiveSupplier(s: Supplier) {
    if (!window.confirm(d.procurement.confirmArchiveSupplier)) return;
    try {
      await api.archiveSupplier(s.id);
      notify(d.procurement.supplierArchived);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  /* -------------------------------------------------------- purchase orders */
  function openPoCreate() {
    setEditingPo(null);
    setPoSupplierId("");
    setPoLines([newLine()]);
    setPoError(null);
    setPoFormOpen(true);
  }
  function openPoEdit(po: PurchaseOrder) {
    setEditingPo(po);
    setPoSupplierId(po.supplierId);
    setPoLines(
      po.items.length > 0
        ? po.items.map((i) => ({
            key: crypto.randomUUID(),
            productId: i.productId,
            quantity: String(i.quantity),
            unitCost: String(i.unitCost),
          }))
        : [newLine()],
    );
    setPoError(null);
    setPoFormOpen(true);
  }
  async function submitPo(e: FormEvent) {
    e.preventDefault();
    if (poSaving) return;
    const items = poLines
      .map((l) => ({
        productId: l.productId,
        quantity: Number(l.quantity),
        unitCost: Number(l.unitCost.replace(",", ".")),
      }))
      .filter(
        (i) =>
          i.productId &&
          Number.isInteger(i.quantity) &&
          i.quantity > 0 &&
          Number.isFinite(i.unitCost) &&
          i.unitCost >= 0,
      );
    if (!poSupplierId || items.length === 0) {
      setPoError(d.procurement.needSupplierAndLine);
      return;
    }
    setPoSaving(true);
    setPoError(null);
    try {
      if (editingPo) {
        await api.updatePurchaseOrder(editingPo.id, { supplierId: poSupplierId, items });
        notify(d.procurement.poUpdated);
      } else {
        await api.createPurchaseOrder({ supplierId: poSupplierId, items });
        notify(d.procurement.poCreated);
      }
      setPoFormOpen(false);
      setEditingPo(null);
      await load();
    } catch (err) {
      setPoError(errorMessage(err, d));
    } finally {
      setPoSaving(false);
    }
  }

  async function poAction(po: PurchaseOrder, action: "submit" | "approve" | "cancel") {
    if (busyId) return;
    if (action === "cancel" && !window.confirm(d.procurement.confirmCancelPo)) return;
    setBusyId(po.id);
    setActionError(null);
    try {
      await api.purchaseOrderAction(po.id, action);
      notify(
        action === "submit"
          ? d.procurement.poSubmitted
          : action === "approve"
            ? d.procurement.poApproved
            : d.procurement.poCancelled,
      );
      await load();
    } catch (err) {
      // e.g. approval self-rule: creator cannot approve their own PO.
      setActionError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  function openReceive(po: PurchaseOrder) {
    setReceivingId(po.id);
    setExpandedId(po.id);
    setReceiveWarehouseId(
      warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? "",
    );
    setReceiveQty(
      Object.fromEntries(
        po.items.map((i) => [i.id, String(Math.max(0, i.quantity - i.receivedQty))]),
      ),
    );
    setReceiveLot(
      Object.fromEntries(po.items.map((i) => [i.id, { lotNumber: "", expiryDate: "" }])),
    );
    setActionError(null);
  }

  async function submitReceive(po: PurchaseOrder) {
    if (busyId) return;
    const lines = po.items
      .map((i) => {
        const lot = receiveLot[i.id];
        return {
          itemId: i.id,
          quantity: Number(receiveQty[i.id] ?? 0),
          ...(lot?.lotNumber.trim() ? { lotNumber: lot.lotNumber.trim() } : {}),
          ...(lot?.expiryDate ? { expiryDate: lot.expiryDate } : {}),
        };
      })
      .filter((l) => Number.isInteger(l.quantity) && l.quantity > 0);
    if (!receiveWarehouseId || lines.length === 0) {
      setActionError(d.procurement.needSupplierAndLine);
      return;
    }
    setBusyId(po.id);
    setActionError(null);
    try {
      await api.receivePurchaseOrder(po.id, { warehouseId: receiveWarehouseId, lines });
      notify(d.procurement.poReceived);
      setReceivingId(null);
      await load();
    } catch (err) {
      setActionError(errorMessage(err, d));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}
      {error ? (
        <ErrorBanner
          message={`${d.procurement.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}

      <Panel
        title={d.procurement.suppliersTitle}
        action={
          write ? (
            <button type="button" className="btn btn-primary" onClick={openSupplierCreate}>
              <Plus size={15} aria-hidden /> {d.procurement.newSupplier}
            </button>
          ) : undefined
        }
      >
        <div className="filters-row">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={showArchivedSuppliers}
              onChange={(e) => setShowArchivedSuppliers(e.target.checked)}
            />
            {d.procurement.showArchived}
          </label>
        </div>
        {supplierFormOpen && write ? (
          <form className="form-card" onSubmit={submitSupplier}>
            <h3>{editingSupplier ? d.procurement.editSupplier : d.procurement.newSupplier}</h3>
            {supplierError ? <ErrorBanner message={supplierError} /> : null}
            <div className="form-grid">
              <Field label={d.common.name} required>
                <input className="input" required value={supplierForm.name}
                  onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} />
              </Field>
              <Field label={d.procurement.ice} hint={d.common.optional}>
                <input className="input" value={supplierForm.ice}
                  onChange={(e) => setSupplierForm({ ...supplierForm, ice: e.target.value })} />
              </Field>
              <Field label={d.common.email} hint={d.common.optional}>
                <input className="input" type="email" value={supplierForm.email}
                  onChange={(e) => setSupplierForm({ ...supplierForm, email: e.target.value })} />
              </Field>
              <Field label={d.common.phone} hint={d.common.optional}>
                <input className="input" value={supplierForm.phone}
                  onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })} />
              </Field>
              <Field label={d.common.address} hint={d.common.optional}>
                <input className="input" value={supplierForm.address}
                  onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })} />
              </Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setSupplierFormOpen(false)} disabled={supplierSaving}>
                {d.common.cancel}
              </button>
              <button type="submit" className="btn btn-primary" disabled={supplierSaving}>
                {supplierSaving ? d.common.saving : editingSupplier ? d.common.save : d.common.create}
              </button>
            </div>
          </form>
        ) : null}
        {loading && suppliers.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : visibleSuppliers.length === 0 ? (
          <EmptyState message={d.procurement.suppliersEmpty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.name}</th>
                  <th>{d.procurement.ice}</th>
                  <th>{d.common.email}</th>
                  <th>{d.common.phone}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {visibleSuppliers.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td className="mono">{s.ice ?? "—"}</td>
                    <td>{s.email ?? "—"}</td>
                    <td>{s.phone ?? "—"}</td>
                    <td>
                      {s.archivedAt ? (
                        <Badge tone="muted">{d.procurement.archived}</Badge>
                      ) : (
                        <Badge tone="green">{d.inventory.statusActive}</Badge>
                      )}
                    </td>
                    <td className="actions-col">
                      {manage && !s.archivedAt ? (
                        <div className="row-actions">
                          <button type="button" className="btn btn-ghost btn-small"
                            onClick={() => openSupplierEdit(s)}
                            aria-label={`${d.common.edit} — ${s.name}`}>
                            <Pencil size={14} aria-hidden />
                          </button>
                          <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                            onClick={() => void archiveSupplier(s)}
                            aria-label={`${d.common.archive} — ${s.name}`}>
                            <Archive size={14} aria-hidden />
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel
        title={d.procurement.purchaseOrdersTitle}
        action={
          write ? (
            <button type="button" className="btn btn-primary" onClick={openPoCreate}>
              <Plus size={15} aria-hidden /> {d.procurement.newPurchaseOrder}
            </button>
          ) : undefined
        }
      >
        {poFormOpen && write ? (
          <form className="form-card" onSubmit={submitPo}>
            <h3>{editingPo ? d.procurement.editPurchaseOrder : d.procurement.newPurchaseOrder}</h3>
            {poError ? <ErrorBanner message={poError} /> : null}
            {activeSuppliers.length === 0 ? (
              <div className="banner banner-info">{d.procurement.noSuppliers}</div>
            ) : null}
            <Field label={d.procurement.supplier} required>
              <select className="input" required value={poSupplierId}
                onChange={(e) => setPoSupplierId(e.target.value)}>
                <option value="">{d.procurement.selectSupplier}</option>
                {activeSuppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <div className="order-lines">
              {poLines.map((line) => {
                const qty = Number(line.quantity);
                const cost = Number(line.unitCost.replace(",", "."));
                const lineTotal =
                  Number.isFinite(qty) && Number.isFinite(cost) && qty > 0 ? qty * cost : 0;
                return (
                  <div key={line.key} className="order-line order-line-po">
                    <select
                      className="input"
                      required
                      value={line.productId}
                      aria-label={d.procurement.selectProduct}
                      onChange={(e) => {
                        const product = productById.get(e.target.value);
                        setPoLines(
                          poLines.map((l) =>
                            l.key === line.key
                              ? {
                                  ...l,
                                  productId: e.target.value,
                                  unitCost:
                                    l.unitCost || (product ? String(product.costPrice || "") : ""),
                                }
                              : l,
                          ),
                        );
                      }}
                    >
                      <option value="">{d.procurement.selectProduct}</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.sku})
                        </option>
                      ))}
                    </select>
                    <input className="input order-line-qty" required type="number" min="1" step="1"
                      value={line.quantity} aria-label={d.common.quantity}
                      onChange={(e) =>
                        setPoLines(poLines.map((l) => (l.key === line.key ? { ...l, quantity: e.target.value } : l)))
                      } />
                    <input className="input order-line-qty" required type="number" min="0" step="0.01"
                      inputMode="decimal" value={line.unitCost} aria-label={d.procurement.unitCost}
                      placeholder={d.procurement.unitCost}
                      onChange={(e) =>
                        setPoLines(poLines.map((l) => (l.key === line.key ? { ...l, unitCost: e.target.value } : l)))
                      } />
                    <span className="order-line-total">{formatMoney(locale, lineTotal)}</span>
                    <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                      onClick={() => setPoLines(poLines.filter((l) => l.key !== line.key))}
                      disabled={poLines.length <= 1} aria-label={d.procurement.removeLine}>
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="order-form-footer">
              <button type="button" className="btn btn-ghost" onClick={() => setPoLines([...poLines, newLine()])}>
                <Plus size={15} aria-hidden /> {d.procurement.addLine}
              </button>
              <span className="estimated-total">
                {d.procurement.estimatedTotal} : <strong>{formatMoney(locale, poTotal)}</strong>
              </span>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setPoFormOpen(false)} disabled={poSaving}>
                {d.common.cancel}
              </button>
              <button type="submit" className="btn btn-primary"
                disabled={poSaving || activeSuppliers.length === 0}>
                {poSaving ? d.common.saving : editingPo ? d.procurement.saveDraft : d.procurement.createDraft}
              </button>
            </div>
          </form>
        ) : null}

        {loading && orders.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : orders.length === 0 ? (
          <EmptyState message={d.procurement.purchaseOrdersEmpty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.date}</th>
                  <th>{d.procurement.supplier}</th>
                  <th className="num">{d.sales.itemsCount}</th>
                  <th className="num">{d.common.total}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((po) => {
                  const expanded = expandedId === po.id;
                  const canReceive =
                    write && (po.status === "APPROVED" || po.status === "PARTIALLY_RECEIVED");
                  return [
                    <tr key={po.id}>
                      <td>{formatDate(locale, po.createdAt)}</td>
                      <td>
                        {po.supplierName || "—"}{" "}
                        <span className="mini-sub mono">
                          {d.procurement.poRef} {po.id.slice(0, 8)}
                        </span>
                      </td>
                      <td className="num">
                        {formatNumber(locale, po.items.reduce((sum, i) => sum + i.quantity, 0))}
                      </td>
                      <td className="num">{formatMoney(locale, po.total)}</td>
                      <td>
                        <Badge tone={poStatusTone(po.status)}>{poStatusLabel(d, po.status)}</Badge>
                      </td>
                      <td className="actions-col">
                        <div className="row-actions">
                          <button type="button" className="btn btn-ghost btn-small"
                            onClick={() => setExpandedId(expanded ? null : po.id)}
                            aria-expanded={expanded}>
                            {expanded ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
                            {d.common.view}
                          </button>
                          {write && po.status === "DRAFT" ? (
                            <>
                              <button type="button" className="btn btn-ghost btn-small"
                                onClick={() => openPoEdit(po)} aria-label={d.procurement.editPurchaseOrder}>
                                <Pencil size={14} aria-hidden />
                              </button>
                              <button type="button" className="btn btn-ghost btn-small"
                                onClick={() => void poAction(po, "submit")} disabled={busyId === po.id}>
                                <Send size={14} aria-hidden /> {d.procurement.submit}
                              </button>
                            </>
                          ) : null}
                          {manage && po.status === "PENDING_APPROVAL" ? (
                            <button type="button" className="btn btn-ghost btn-small"
                              onClick={() => void poAction(po, "approve")} disabled={busyId === po.id}>
                              <CheckCircle2 size={14} aria-hidden /> {d.procurement.approve}
                            </button>
                          ) : null}
                          {canReceive ? (
                            <button type="button" className="btn btn-ghost btn-small"
                              onClick={() => openReceive(po)} disabled={busyId === po.id}>
                              <PackageCheck size={14} aria-hidden /> {d.procurement.receive}
                            </button>
                          ) : null}
                          {manage &&
                          po.status !== "RECEIVED" &&
                          po.status !== "CANCELLED" ? (
                            <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void poAction(po, "cancel")} disabled={busyId === po.id}>
                              <Ban size={14} aria-hidden /> {d.procurement.cancelPo}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>,
                    expanded ? (
                      <tr key={`${po.id}-detail`} className="detail-row">
                        <td colSpan={6}>
                          <div className="order-detail">
                            <h4>
                              {d.procurement.detail} · {d.procurement.poRef} {po.id.slice(0, 8)} —{" "}
                              {poStatusLabel(d, po.status)}
                            </h4>
                            <table className="table table-inner">
                              <thead>
                                <tr>
                                  <th>{d.common.name}</th>
                                  <th>{d.inventory.sku}</th>
                                  <th className="num">{d.common.quantity}</th>
                                  <th className="num">{d.procurement.received}</th>
                                  <th className="num">{d.procurement.remaining}</th>
                                  <th className="num">{d.procurement.unitCost}</th>
                                  <th className="num">{d.sales.lineTotal}</th>
                                  {receivingId === po.id ? (
                                    <>
                                      <th className="num">{d.procurement.receiveQty}</th>
                                      <th>
                                        {d.inventory.lotNumber} ({d.common.optional})
                                      </th>
                                      <th>
                                        {d.inventory.expiryDate} ({d.common.optional})
                                      </th>
                                    </>
                                  ) : null}
                                </tr>
                              </thead>
                              <tbody>
                                {po.items.map((i) => (
                                  <tr key={i.id}>
                                    <td>
                                      {i.productName}
                                      {receivingId === po.id &&
                                      productById.get(i.productId)?.trackLots ? (
                                        <>
                                          {" "}
                                          <Badge tone="gold">
                                            {d.inventory.lotsTitle}
                                          </Badge>
                                        </>
                                      ) : null}
                                    </td>
                                    <td className="mono">{i.sku}</td>
                                    <td className="num">{formatNumber(locale, i.quantity)}</td>
                                    <td className="num">{formatNumber(locale, i.receivedQty)}</td>
                                    <td className="num">
                                      {formatNumber(locale, Math.max(0, i.quantity - i.receivedQty))}
                                    </td>
                                    <td className="num">{formatMoney(locale, i.unitCost)}</td>
                                    <td className="num">{formatMoney(locale, i.lineTotal)}</td>
                                    {receivingId === po.id ? (
                                      <>
                                        <td className="num">
                                          <input
                                            className="input receive-qty"
                                            type="number"
                                            min="0"
                                            max={Math.max(0, i.quantity - i.receivedQty)}
                                            step="1"
                                            value={receiveQty[i.id] ?? "0"}
                                            aria-label={`${d.procurement.receiveQty} — ${i.productName}`}
                                            onChange={(e) =>
                                              setReceiveQty({
                                                ...receiveQty,
                                                [i.id]: e.target.value,
                                              })
                                            }
                                          />
                                        </td>
                                        <td>
                                          <input
                                            className="input receive-lot"
                                            value={receiveLot[i.id]?.lotNumber ?? ""}
                                            aria-label={`${d.inventory.lotNumber} — ${i.productName}`}
                                            onChange={(e) =>
                                              setReceiveLot({
                                                ...receiveLot,
                                                [i.id]: {
                                                  lotNumber: e.target.value,
                                                  expiryDate:
                                                    receiveLot[i.id]?.expiryDate ?? "",
                                                },
                                              })
                                            }
                                          />
                                        </td>
                                        <td>
                                          <input
                                            className="input receive-lot"
                                            type="date"
                                            value={receiveLot[i.id]?.expiryDate ?? ""}
                                            aria-label={`${d.inventory.expiryDate} — ${i.productName}`}
                                            onChange={(e) =>
                                              setReceiveLot({
                                                ...receiveLot,
                                                [i.id]: {
                                                  lotNumber:
                                                    receiveLot[i.id]?.lotNumber ?? "",
                                                  expiryDate: e.target.value,
                                                },
                                              })
                                            }
                                          />
                                        </td>
                                      </>
                                    ) : null}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            {receivingId === po.id ? (
                              <div className="receive-form">
                                <Field label={d.procurement.receiveWarehouse} required>
                                  <select className="input" required value={receiveWarehouseId}
                                    onChange={(e) => setReceiveWarehouseId(e.target.value)}>
                                    <option value="">{d.inventory.warehouse}</option>
                                    {warehouses.map((w) => (
                                      <option key={w.id} value={w.id}>
                                        {w.name}
                                        {w.isDefault ? ` (${d.inventory.isDefault})` : ""}
                                      </option>
                                    ))}
                                  </select>
                                </Field>
                                <div className="form-actions">
                                  <button type="button" className="btn btn-ghost"
                                    onClick={() => setReceivingId(null)} disabled={busyId === po.id}>
                                    {d.common.cancel}
                                  </button>
                                  <button type="button" className="btn btn-primary"
                                    onClick={() => void submitReceive(po)}
                                    disabled={busyId === po.id || !receiveWarehouseId}>
                                    {busyId === po.id ? d.common.saving : d.procurement.receiveSubmit}
                                  </button>
                                </div>
                              </div>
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
    </div>
  );
}
