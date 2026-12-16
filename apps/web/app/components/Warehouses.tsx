"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Archive, ArrowRightLeft, ClipboardCheck, Pencil, Plus, Star } from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type Product,
  type StockCountLine,
  type Warehouse,
} from "../lib/api";
import { formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Panel, type SectionProps } from "./ui";

export interface WarehousesProps extends SectionProps {
  warehouses: Warehouse[];
  products: Product[];
  onChanged: () => Promise<void>;
}

export function warehouseQty(product: Product, warehouseId: string): number | null {
  const level = product.stockLevels.find((l) => l.warehouseId === warehouseId);
  return level ? level.quantity : product.stockLevels.length > 0 ? 0 : null;
}

export default function Warehouses({
  d,
  locale,
  role,
  notify,
  warehouses,
  products,
  onChanged,
}: WarehousesProps) {
  const write = canWrite(role);
  const manage = canManage(role);
  const active = warehouses.filter((w) => !w.archivedAt);
  const activeProducts = useMemo(() => products.filter((p) => !p.archivedAt), [products]);

  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Warehouse | null>(null);
  const [form, setForm] = useState({ name: "", code: "" });
  const [saving, setSaving] = useState(false);

  // transfer
  const [transfer, setTransfer] = useState({
    productId: "",
    fromWarehouseId: "",
    toWarehouseId: "",
    quantity: "1",
    reason: "",
  });
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);

  // stock count
  const [countWarehouseId, setCountWarehouseId] = useState("");
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<StockCountLine[] | null>(null);
  const [countError, setCountError] = useState<string | null>(null);
  const [countBusy, setCountBusy] = useState(false);

  function openCreate() {
    setEditing(null);
    setForm({ name: "", code: "" });
    setError(null);
    setFormOpen(true);
  }
  function openEdit(w: Warehouse) {
    setEditing(w);
    setForm({ name: w.name, code: w.code });
    setError(null);
    setFormOpen(true);
  }

  async function submitWarehouse(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.updateWarehouse(editing.id, {
          name: form.name.trim(),
          code: form.code.trim() || undefined,
        });
        notify(d.inventory.warehouseUpdated);
      } else {
        await api.createWarehouse({ name: form.name.trim(), code: form.code.trim() || undefined });
        notify(d.inventory.warehouseCreated);
      }
      setFormOpen(false);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  async function archiveWarehouse(w: Warehouse) {
    if (!window.confirm(d.inventory.confirmArchiveWarehouse)) return;
    setError(null);
    try {
      await api.archiveWarehouse(w.id);
      notify(d.inventory.warehouseArchived);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function setDefault(w: Warehouse) {
    setError(null);
    try {
      await api.setDefaultWarehouse(w.id);
      notify(d.inventory.warehouseDefaultSet);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function submitTransfer(e: FormEvent) {
    e.preventDefault();
    if (transferring) return;
    if (transfer.fromWarehouseId === transfer.toWarehouseId) {
      setTransferError(d.inventory.transferSameWarehouse);
      return;
    }
    setTransferring(true);
    setTransferError(null);
    try {
      await api.transferStock({
        productId: transfer.productId,
        fromWarehouseId: transfer.fromWarehouseId,
        toWarehouseId: transfer.toWarehouseId,
        quantity: Number(transfer.quantity),
        reason: transfer.reason.trim() || undefined,
      });
      notify(d.inventory.transferDone);
      setTransfer({ ...transfer, quantity: "1", reason: "" });
      await onChanged();
    } catch (err) {
      setTransferError(errorMessage(err, d));
    } finally {
      setTransferring(false);
    }
  }

  function startCount(warehouseId: string) {
    setCountWarehouseId(warehouseId);
    setPreview(null);
    setCountError(null);
    setCounted(
      Object.fromEntries(
        activeProducts.map((p) => [p.id, String(warehouseQty(p, warehouseId) ?? p.stock)]),
      ),
    );
  }

  function countLines(): { productId: string; countedQty: number }[] {
    return activeProducts
      .map((p) => ({ productId: p.id, countedQty: Number(counted[p.id] ?? "") }))
      .filter((l) => Number.isInteger(l.countedQty) && l.countedQty >= 0);
  }

  async function previewCount() {
    if (countBusy || !countWarehouseId) return;
    setCountBusy(true);
    setCountError(null);
    try {
      setPreview(
        await api.stockCountPreview({ warehouseId: countWarehouseId, lines: countLines() }),
      );
    } catch (err) {
      setCountError(errorMessage(err, d));
    } finally {
      setCountBusy(false);
    }
  }

  async function applyCount() {
    if (countBusy || !countWarehouseId) return;
    if (!window.confirm(d.inventory.confirmApplyCount)) return;
    setCountBusy(true);
    setCountError(null);
    try {
      await api.applyStockCount({ warehouseId: countWarehouseId, lines: countLines() });
      notify(d.inventory.countApplied);
      setPreview(null);
      await onChanged();
      startCount(countWarehouseId);
    } catch (err) {
      setCountError(errorMessage(err, d));
    } finally {
      setCountBusy(false);
    }
  }

  const previewByProduct = new Map((preview ?? []).map((l) => [l.productId, l]));
  const hasVariance = (preview ?? []).some((l) => l.variance !== 0);

  return (
    <div className="stack">
      <Panel
        title={d.inventory.warehousesTitle}
        action={
          manage ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={15} aria-hidden /> {d.inventory.newWarehouse}
            </button>
          ) : undefined
        }
      >
        {error ? <ErrorBanner message={error} /> : null}
        {formOpen && manage ? (
          <form className="form-card" onSubmit={submitWarehouse}>
            <h3>{editing ? d.inventory.editWarehouse : d.inventory.newWarehouse}</h3>
            <div className="form-grid">
              <Field label={d.inventory.warehouseName} required>
                <input className="input" required value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label={d.inventory.warehouseCode} hint={d.common.optional}>
                <input className="input" value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })} />
              </Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)} disabled={saving}>
                {d.common.cancel}
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? d.common.saving : editing ? d.common.save : d.common.create}
              </button>
            </div>
          </form>
        ) : null}
        {warehouses.length === 0 ? (
          <EmptyState message={d.inventory.warehousesEmpty} />
        ) : (
          <ul className="mini-list">
            {warehouses.map((w) => (
              <li key={w.id}>
                <div className="mini-main">
                  <span className="mini-title">
                    {w.name}
                    {w.code ? <span className="mini-sub mono"> · {w.code}</span> : null}
                  </span>
                  <span className="mini-sub">
                    {formatNumber(locale, w.stockUnits)} {d.inventory.warehouseUnits}
                  </span>
                </div>
                {w.isDefault && !w.archivedAt ? (
                  <Badge tone="gold">{d.inventory.isDefault}</Badge>
                ) : null}
                {w.archivedAt ? <Badge tone="muted">{d.inventory.statusArchived}</Badge> : null}
                {manage && !w.archivedAt ? (
                  <div className="row-actions">
                    {!w.isDefault ? (
                      <button type="button" className="btn btn-ghost btn-small"
                        onClick={() => void setDefault(w)}>
                        <Star size={14} aria-hidden /> {d.inventory.setDefault}
                      </button>
                    ) : null}
                    <button type="button" className="btn btn-ghost btn-small"
                      onClick={() => openEdit(w)} aria-label={`${d.common.edit} — ${w.name}`}>
                      <Pencil size={14} aria-hidden />
                    </button>
                    <button type="button" className="btn btn-ghost btn-small btn-danger-ghost"
                      onClick={() => void archiveWarehouse(w)}
                      aria-label={`${d.common.archive} — ${w.name}`}>
                      <Archive size={14} aria-hidden />
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {write && active.length >= 2 ? (
        <Panel title={d.inventory.transferTitle}>
          {transferError ? <ErrorBanner message={transferError} /> : null}
          <form className="form-card form-card-plain" onSubmit={submitTransfer}>
            <div className="form-grid">
              <Field label={d.inventory.transferProduct} required>
                <select className="input" required value={transfer.productId}
                  onChange={(e) => setTransfer({ ...transfer, productId: e.target.value })}>
                  <option value="">{d.sales.selectProduct}</option>
                  {activeProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.sku}) — {formatNumber(locale, p.stock)} {d.sales.availableStock}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={d.common.quantity} required>
                <input className="input" required type="number" min="1" step="1"
                  value={transfer.quantity}
                  onChange={(e) => setTransfer({ ...transfer, quantity: e.target.value })} />
              </Field>
              <Field label={d.inventory.transferFrom} required>
                <select className="input" required value={transfer.fromWarehouseId}
                  onChange={(e) => setTransfer({ ...transfer, fromWarehouseId: e.target.value })}>
                  <option value="">{d.inventory.warehouse}</option>
                  {active.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </Field>
              <Field label={d.inventory.transferTo} required>
                <select className="input" required value={transfer.toWarehouseId}
                  onChange={(e) => setTransfer({ ...transfer, toWarehouseId: e.target.value })}>
                  <option value="">{d.inventory.warehouse}</option>
                  {active.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </Field>
              <Field label={d.inventory.transferReason}>
                <input className="input" value={transfer.reason}
                  onChange={(e) => setTransfer({ ...transfer, reason: e.target.value })} />
              </Field>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={transferring}>
                <ArrowRightLeft size={15} aria-hidden />
                {transferring ? d.common.saving : d.inventory.transferSubmit}
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      {write && active.length >= 1 ? (
        <Panel title={d.inventory.countTitle}>
          <p className="muted-text">{d.inventory.countHint}</p>
          {countError ? <ErrorBanner message={countError} /> : null}
          <div className="filters-row">
            <Field label={d.inventory.countWarehouse}>
              <select className="input select-inline" value={countWarehouseId}
                onChange={(e) => startCount(e.target.value)}>
                <option value="">{d.inventory.warehouse}</option>
                {active.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </Field>
          </div>
          {countWarehouseId ? (
            activeProducts.length === 0 ? (
              <EmptyState message={d.inventory.emptyAll} />
            ) : (
              <>
                <div className="table-wrap table-wrap-preview">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{d.common.name}</th>
                        <th>{d.inventory.sku}</th>
                        <th className="num">{d.inventory.currentQty}</th>
                        <th className="num">{d.inventory.countedQty}</th>
                        {preview ? <th className="num">{d.inventory.variance}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {activeProducts.map((p) => {
                        const line = previewByProduct.get(p.id);
                        const current = line
                          ? line.currentQty
                          : (warehouseQty(p, countWarehouseId) ?? p.stock);
                        return (
                          <tr key={p.id} className={line && line.variance !== 0 ? "row-overdue" : undefined}>
                            <td>{p.name}</td>
                            <td className="mono">{p.sku}</td>
                            <td className="num">{formatNumber(locale, current)}</td>
                            <td className="num">
                              <input
                                className="input receive-qty"
                                type="number"
                                min="0"
                                step="1"
                                value={counted[p.id] ?? ""}
                                aria-label={`${d.inventory.countedQty} — ${p.name}`}
                                onChange={(e) => {
                                  setCounted({ ...counted, [p.id]: e.target.value });
                                  setPreview(null);
                                }}
                              />
                            </td>
                            {preview ? (
                              <td className="num">
                                {line ? (
                                  <span className={line.variance === 0 ? "" : line.variance > 0 ? "qty-in" : "qty-out"}>
                                    {line.variance > 0 ? "+" : ""}
                                    {formatNumber(locale, line.variance)}
                                  </span>
                                ) : (
                                  "—"
                                )}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {preview && !hasVariance ? (
                  <div className="banner banner-success" role="status">
                    {d.inventory.countNoVariance}
                  </div>
                ) : null}
                <div className="form-actions">
                  <button type="button" className="btn btn-ghost"
                    onClick={() => void previewCount()} disabled={countBusy}>
                    <ClipboardCheck size={15} aria-hidden />
                    {countBusy ? d.common.loading : d.inventory.countPreview}
                  </button>
                  <button type="button" className="btn btn-primary"
                    onClick={() => void applyCount()} disabled={countBusy || !preview}>
                    {countBusy ? d.common.saving : d.inventory.countApply}
                  </button>
                </div>
              </>
            )
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}
