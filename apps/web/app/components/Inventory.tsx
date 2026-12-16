"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  Download,
  FileUp,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type Category,
  type Product,
  type ProductLot,
  type StockMovement,
  type Warehouse,
} from "../lib/api";
import {
  IMPORT_TEMPLATE,
  datedFilename,
  downloadCsv,
  parseProductImport,
  toCsv,
  type ParsedImport,
} from "../lib/csv";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { enqueue, isOnline, type QueuedStockMovement } from "../lib/offline";
import { OfflineQueuePanel } from "./Offline";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";
import Warehouses, { warehouseQty } from "./Warehouses";

const TAX_RATES = [0, 7, 10, 14, 20];

/** Whole days from today (local) until an ISO expiry date; null if unknown. */
function daysUntilExpiry(expiryDate: string | null): number | null {
  if (!expiryDate) return null;
  const expiry = new Date(`${expiryDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(expiry.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
}

interface ProductForm {
  name: string;
  sku: string;
  unitPrice: string;
  costPrice: string;
  taxRate: string;
  initialStock: string;
  reorderLevel: string;
  categoryId: string;
  warehouseId: string;
  trackLots: boolean;
}

const EMPTY_FORM: ProductForm = {
  name: "",
  sku: "",
  unitPrice: "",
  costPrice: "",
  taxRate: "20",
  initialStock: "0",
  reorderLevel: "0",
  categoryId: "",
  warehouseId: "",
  trackLots: false,
};

export default function Inventory({ d, locale, role, organizationId, notify, onNavigate, onOpenCustomer, onCreateReturn }: SectionProps) {
  const write = canWrite(role);
  const manage = canManage(role);

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState<ProductForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementQty, setMovementQty] = useState("");
  const [movementReason, setMovementReason] = useState("");
  const [movementWarehouseId, setMovementWarehouseId] = useState("");
  const [movementError, setMovementError] = useState<string | null>(null);
  const [movementSaving, setMovementSaving] = useState(false);
  const [movementLotNumber, setMovementLotNumber] = useState("");
  const [movementExpiryDate, setMovementExpiryDate] = useState("");
  const [lots, setLots] = useState<ProductLot[]>([]);
  const [lotsLoading, setLotsLoading] = useState(false);
  const [lotsError, setLotsError] = useState<string | null>(null);

  const [newCategory, setNewCategory] = useState("");
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [categorySaving, setCategorySaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [importParsed, setImportParsed] = useState<ParsedImport | null>(null);
  const [importFileName, setImportFileName] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    created: number;
    errors: { fileRow: number; sku?: string; message: string }[];
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importWarehouseId, setImportWarehouseId] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadCategories = useCallback(async () => {
    setCategories(await api.categories());
  }, []);

  const loadWarehouses = useCallback(async () => {
    try {
      const rows = await api.warehouses();
      setWarehouses(rows);
      const fallback = rows.find((w) => w.isDefault && !w.archivedAt)?.id ?? rows.find((w) => !w.archivedAt)?.id ?? "";
      setMovementWarehouseId((prev) => prev || fallback);
      setImportWarehouseId((prev) => prev || fallback);
    } catch {
      setWarehouses([]);
    }
  }, []);

  const loadProducts = useCallback(async () => {
    const rows = await api.products({
      q: search.trim() || undefined,
      categoryId: categoryFilter || undefined,
    });
    setProducts(rows);
  }, [search, categoryFilter]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([loadProducts(), loadCategories(), loadWarehouses()]);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadProducts, loadCategories, loadWarehouses]);

  useEffect(() => {
    const timer = setTimeout(() => void loadAll(), search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadAll, search]);

  const visibleProducts = useMemo(
    () => products.filter((p) => showArchived || !p.archivedAt),
    [products, showArchived],
  );
  const selected = products.find((p) => p.id === selectedId) ?? null;

  const loadMovements = useCallback(async (productId: string) => {
    setMovementsLoading(true);
    setMovementError(null);
    try {
      setMovements(await api.stockMovements(productId));
    } catch (err) {
      setMovementError(errorMessage(err, d));
      setMovements([]);
    } finally {
      setMovementsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadLots = useCallback(async (productId: string) => {
    setLotsLoading(true);
    setLotsError(null);
    try {
      setLots(await api.productLots(productId));
    } catch (err) {
      setLotsError(errorMessage(err, d));
      setLots([]);
    } finally {
      setLotsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectProduct(p: Product) {
    setSelectedId(p.id);
    setMovementLotNumber("");
    setMovementExpiryDate("");
    void loadMovements(p.id);
    void loadLots(p.id);
  }

  function openCreate() {
    setEditing(null);
    setForm({
      ...EMPTY_FORM,
      warehouseId:
        warehouses.find((w) => w.isDefault && !w.archivedAt)?.id ??
        warehouses.find((w) => !w.archivedAt)?.id ??
        "",
    });
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(p: Product) {
    setEditing(p);
    setForm({
      name: p.name,
      sku: p.sku,
      unitPrice: String(p.unitPrice),
      costPrice: String(p.costPrice ?? ""),
      taxRate: String(p.taxRate ?? 20),
      initialStock: String(p.stock),
      reorderLevel: String(p.reorderLevel),
      categoryId: p.categoryId ?? "",
      warehouseId: "",
      trackLots: p.trackLots,
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function submitProduct(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const unitPrice = Number(form.unitPrice.replace(",", "."));
      const costPrice = form.costPrice ? Number(form.costPrice.replace(",", ".")) : undefined;
      const taxRate = Number(form.taxRate);
      const reorderLevel = Number(form.reorderLevel || 0);
      if (editing) {
        await api.updateProduct(editing.id, {
          name: form.name.trim(),
          sku: form.sku.trim(),
          unitPrice,
          costPrice,
          taxRate,
          reorderLevel,
          categoryId: form.categoryId || null,
          trackLots: form.trackLots,
        });
        notify(d.inventory.productUpdated);
      } else {
        await api.createProduct({
          name: form.name.trim(),
          sku: form.sku.trim(),
          unitPrice,
          costPrice,
          taxRate,
          initialStock: Number(form.initialStock || 0),
          reorderLevel,
          categoryId: form.categoryId || undefined,
          warehouseId: form.warehouseId || undefined,
          trackLots: form.trackLots,
        });
        notify(d.inventory.productCreated);
      }
      setFormOpen(false);
      setEditing(null);
      await Promise.all([loadProducts(), loadCategories()]);
    } catch (err) {
      setFormError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  async function archiveProduct(p: Product) {
    if (!window.confirm(d.inventory.confirmArchiveProduct)) return;
    try {
      await api.archiveProduct(p.id);
      notify(d.inventory.productArchived);
      await Promise.all([loadProducts(), loadCategories()]);
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function restoreProduct(p: Product) {
    try {
      await api.restoreProduct(p.id);
      notify(d.inventory.productRestored);
      await Promise.all([loadProducts(), loadCategories()]);
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  async function submitMovement(e: FormEvent) {
    e.preventDefault();
    if (!selected || movementSaving) return;
    setMovementSaving(true);
    setMovementError(null);
    try {
      const quantity = Number(movementQty);
      if (!isOnline()) {
        // Known offline BEFORE sending: queue the movement for sync.
        // (Movements have no server idempotency key, so we never queue
        // after an ambiguous mid-send network failure.)
        const warehouse = warehouses.find((w) => w.id === movementWarehouseId);
        const queued: QueuedStockMovement = {
          kind: "stockMovement",
          id: crypto.randomUUID(),
          organizationId,
          createdAt: new Date().toISOString(),
          status: "pending",
          attempts: 0,
          lastAttemptAt: null,
          lastError: null,
          productId: selected.id,
          productName: selected.name,
          sku: selected.sku,
          quantity,
          reason: movementReason.trim(),
          warehouseId: movementWarehouseId || null,
          warehouseName: warehouse?.name ?? null,
          ...(quantity > 0 && movementLotNumber.trim()
            ? { lotNumber: movementLotNumber.trim() }
            : {}),
          ...(quantity > 0 && movementExpiryDate
            ? { expiryDate: movementExpiryDate }
            : {}),
        };
        await enqueue(queued);
        setMovementQty("");
        setMovementReason("");
        setMovementLotNumber("");
        setMovementExpiryDate("");
        notify(d.inventory.movementQueued);
        return;
      }
      await api.createStockMovement(selected.id, {
        quantity,
        reason: movementReason.trim(),
        warehouseId: movementWarehouseId || undefined,
        ...(quantity > 0 && movementLotNumber.trim()
          ? { lotNumber: movementLotNumber.trim() }
          : {}),
        ...(quantity > 0 && movementExpiryDate
          ? { expiryDate: movementExpiryDate }
          : {}),
      });
      setMovementQty("");
      setMovementReason("");
      setMovementLotNumber("");
      setMovementExpiryDate("");
      notify(d.inventory.movementSaved);
      await Promise.all([
        loadProducts(),
        loadMovements(selected.id),
        loadLots(selected.id),
        loadWarehouses(),
      ]);
    } catch (err) {
      setMovementError(errorMessage(err, d));
    } finally {
      setMovementSaving(false);
    }
  }

  async function submitCategory(e: FormEvent) {
    e.preventDefault();
    if (categorySaving || !newCategory.trim()) return;
    setCategorySaving(true);
    setCategoryError(null);
    try {
      await api.createCategory(newCategory.trim());
      setNewCategory("");
      notify(d.inventory.categoryCreated);
      await loadCategories();
    } catch (err) {
      setCategoryError(errorMessage(err, d));
    } finally {
      setCategorySaving(false);
    }
  }

  async function submitRename(id: string) {
    if (!renameValue.trim()) return;
    setCategoryError(null);
    try {
      await api.updateCategory(id, renameValue.trim());
      setRenamingId(null);
      notify(d.inventory.categoryUpdated);
      await Promise.all([loadCategories(), loadProducts()]);
    } catch (err) {
      setCategoryError(errorMessage(err, d));
    }
  }

  async function deleteCategory(c: Category) {
    if (!window.confirm(d.inventory.confirmDeleteCategory)) return;
    setCategoryError(null);
    try {
      await api.deleteCategory(c.id);
      notify(d.inventory.categoryDeleted);
      if (categoryFilter === c.id) setCategoryFilter("");
      await Promise.all([loadCategories(), loadProducts()]);
    } catch (err) {
      setCategoryError(errorMessage(err, d));
    }
  }

  function exportProducts() {
    const csv = toCsv(
      ["name", "sku", "categoryName", "unitPrice", "costPrice", "taxRate", "stock", "reorderLevel", "trackLots", "warehouseStock", "archivedAt"],
      visibleProducts.map((p) => [
        p.name,
        p.sku,
        p.category?.name ?? "",
        p.unitPrice,
        p.costPrice,
        p.taxRate,
        p.stock,
        p.reorderLevel,
        p.trackLots ? "true" : "false",
        p.stockLevels.map((l) => `${l.warehouseName}:${l.quantity}`).join("; "),
        p.archivedAt ?? "",
      ]),
    );
    downloadCsv(datedFilename("nexora-products"), csv);
  }

  function exportMovements() {
    if (!selected) return;
    const csv = toCsv(
      ["productName", "sku", "quantity", "reason", "warehouseName", "createdAt"],
      movements.map((m) => [selected.name, selected.sku, m.quantity, m.reason, m.warehouseName ?? "", m.createdAt]),
    );
    downloadCsv(datedFilename(`nexora-movements-${selected.sku}`), csv);
  }

  async function onImportFile(file: File) {
    setImportError(null);
    setImportResult(null);
    setImportFileName(file.name);
    try {
      const text = await file.text();
      setImportParsed(parseProductImport(text));
    } catch {
      setImportParsed(null);
      setImportError(d.common.genericError);
    }
  }

  async function submitImport() {
    if (!importParsed || importing) return;
    const valid = importParsed.rows.filter((r) => r.errors.length === 0);
    if (valid.length === 0) {
      setImportError(d.inventory.importNoValid);
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const result = await api.importProducts(valid.map((r) => r.input), importWarehouseId || undefined);
      setImportResult({
        created: result.created,
        errors: (result.errors ?? []).map((e) => ({
          // Server row numbers are relative to the submitted rows; map back
          // to the original file row when possible.
          fileRow: valid[e.row - 1]?.fileRow ?? valid[e.row]?.fileRow ?? e.row,
          sku: e.sku,
          message: e.message,
        })),
      });
      notify(`${formatNumber(locale, result.created)} ${d.inventory.importCreated}`);
      setImportParsed(null);
      setImportFileName("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      await Promise.all([loadProducts(), loadCategories()]);
    } catch (err) {
      setImportError(errorMessage(err, d));
    } finally {
      setImporting(false);
    }
  }

  const validImportRows = importParsed?.rows.filter((r) => r.errors.length === 0) ?? [];
  const invalidImportRows = importParsed?.rows.filter((r) => r.errors.length > 0) ?? [];

  return (
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}
      {write && !manage ? <div className="banner banner-info">{d.common.memberNotice}</div> : null}
      {error ? (
        <ErrorBanner message={`${d.inventory.loadError} ${error}`} retryLabel={d.common.retry} onRetry={() => void loadAll()} />
      ) : null}
      <OfflineQueuePanel
        d={d}
        locale={locale}
        organizationId={organizationId}
        notify={notify}
        onChanged={() => void loadAll()}
      />

      <Panel
        title={d.inventory.productsTitle}
        action={
          <div className="toolbar-actions">
            <button type="button" className="btn btn-ghost" onClick={exportProducts} disabled={visibleProducts.length === 0}>
              <Download size={15} aria-hidden /> {d.inventory.exportProducts}
            </button>
            {write ? (
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> {d.inventory.newProduct}
              </button>
            ) : null}
          </div>
        }
      >
        <div className="filters-row">
          <label className="search-box">
            <Search size={16} aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={d.inventory.searchPlaceholder}
              aria-label={d.common.search}
            />
          </label>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label={d.inventory.categoryFilter}
            className="input select-inline"
          >
            <option value="">{d.inventory.allCategories}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {warehouses.length > 0 ? (
            <select
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
              aria-label={d.inventory.warehouseFilter}
              className="input select-inline"
            >
              <option value="">{d.inventory.allWarehouses}</option>
              {warehouses
                .filter((w) => !w.archivedAt)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
            </select>
          ) : null}
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            {d.inventory.showArchived}
          </label>
        </div>

        {formOpen && write ? (
          <form className="form-card" onSubmit={submitProduct}>
            <h3>{editing ? d.inventory.editProduct : d.inventory.newProduct}</h3>
            {formError ? <ErrorBanner message={formError} /> : null}
            <div className="form-grid">
              <Field label={d.common.name} required>
                <input
                  className="input"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </Field>
              <Field label={d.inventory.sku} required>
                <input
                  className="input"
                  required
                  value={form.sku}
                  onChange={(e) => setForm({ ...form, sku: e.target.value })}
                />
              </Field>
              <Field label={`${d.inventory.unitPrice} (MAD)`} required>
                <input
                  className="input"
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={form.unitPrice}
                  onChange={(e) => setForm({ ...form, unitPrice: e.target.value })}
                />
              </Field>
              <Field label={d.inventory.category}>
                <select
                  className="input"
                  value={form.categoryId}
                  onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
                >
                  <option value="">{d.inventory.noCategory}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              {!editing ? (
                <Field label={d.inventory.initialStock}>
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="1"
                    value={form.initialStock}
                    onChange={(e) => setForm({ ...form, initialStock: e.target.value })}
                  />
                </Field>
              ) : null}
              <Field label={`${d.inventory.costPrice} (MAD)`} hint={d.common.optional}>
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={form.costPrice}
                  onChange={(e) => setForm({ ...form, costPrice: e.target.value })}
                />
              </Field>
              <Field label={`${d.inventory.taxRate} (%)`}>
                <select
                  className="input"
                  value={form.taxRate}
                  onChange={(e) => setForm({ ...form, taxRate: e.target.value })}
                >
                  {TAX_RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate} %
                    </option>
                  ))}
                </select>
              </Field>
              {!editing && warehouses.length > 0 ? (
                <Field label={d.inventory.initialWarehouse}>
                  <select
                    className="input"
                    value={form.warehouseId}
                    onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}
                  >
                    <option value="">{d.inventory.defaultWarehouse}</option>
                    {warehouses
                      .filter((w) => !w.archivedAt)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {w.isDefault ? ` (${d.inventory.isDefault})` : ""}
                        </option>
                      ))}
                  </select>
                </Field>
              ) : null}
              <Field label={d.inventory.reorderLevel}>
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="1"
                  value={form.reorderLevel}
                  onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })}
                />
              </Field>
              <div className="field">
                <span className="field-label">{d.inventory.trackLots}</span>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={form.trackLots}
                    onChange={(e) => setForm({ ...form, trackLots: e.target.checked })}
                  />
                  {d.inventory.trackLotsHint}
                </label>
              </div>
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

        {loading && products.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : visibleProducts.length === 0 ? (
          <EmptyState message={search || categoryFilter ? d.inventory.empty : d.inventory.emptyAll} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.name}</th>
                  <th>{d.inventory.sku}</th>
                  <th>{d.inventory.category}</th>
                  <th className="num">{d.inventory.unitPrice}</th>
                  <th className="num">{d.inventory.costPrice}</th>
                  <th className="num">{d.inventory.taxRate}</th>
                  <th className="num">{d.inventory.stock}</th>
                  <th className="num">{d.inventory.reorderLevel}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {visibleProducts.map((p) => (
                  <tr key={p.id} className={p.id === selectedId ? "row-selected" : undefined}>
                    <td>
                      <button type="button" className="link-button" onClick={() => selectProduct(p)}>
                        {p.name}
                      </button>
                      {p.trackLots ? (
                        <>
                          {" "}
                          <Badge tone="gold">{d.inventory.lotsTitle}</Badge>
                        </>
                      ) : null}
                      {p.stockLevels.length > 0 ? (
                        <div className="stock-levels" aria-label={d.inventory.stockByWarehouse}>
                          {p.stockLevels.map((l) => (
                            <span key={l.warehouseId} className="stock-level-chip">
                              {l.warehouseName} : {formatNumber(locale, l.quantity)}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </td>
                    <td className="mono">{p.sku}</td>
                    <td>{p.category?.name ?? "—"}</td>
                    <td className="num">{formatMoney(locale, p.unitPrice)}</td>
                    <td className="num">{formatMoney(locale, p.costPrice)}</td>
                    <td className="num">{formatNumber(locale, p.taxRate)} %</td>
                    <td className="num">
                      {warehouseFilter
                        ? formatNumber(locale, warehouseQty(p, warehouseFilter) ?? p.stock)
                        : formatNumber(locale, p.stock)}
                      {warehouseFilter ? (
                        <span className="mini-sub"> / {formatNumber(locale, p.stock)}</span>
                      ) : null}
                    </td>
                    <td className="num">{formatNumber(locale, p.reorderLevel)}</td>
                    <td>
                      {p.archivedAt ? (
                        <Badge tone="muted">{d.inventory.statusArchived}</Badge>
                      ) : p.stock <= 0 ? (
                        <Badge tone="red">{d.inventory.statusOut}</Badge>
                      ) : p.stock <= p.reorderLevel ? (
                        <Badge tone="amber">{d.inventory.statusLow}</Badge>
                      ) : (
                        <Badge tone="green">{d.inventory.statusActive}</Badge>
                      )}
                    </td>
                    <td className="actions-col">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => selectProduct(p)}
                          aria-label={`${d.inventory.movementsTitle} — ${p.name}`}
                        >
                          <History size={14} aria-hidden />
                        </button>
                        {manage && !p.archivedAt ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => openEdit(p)}
                              aria-label={`${d.common.edit} — ${p.name}`}
                            >
                              <Pencil size={14} aria-hidden />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void archiveProduct(p)}
                              aria-label={`${d.common.archive} — ${p.name}`}
                            >
                              <Archive size={14} aria-hidden />
                            </button>
                          </>
                        ) : null}
                        {manage && p.archivedAt ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => void restoreProduct(p)}
                          >
                            <RotateCcw size={14} aria-hidden /> {d.common.restore}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="grid-2">
        <Panel
          title={
            selected
              ? `${d.inventory.movementsTitle} — ${selected.name}`
              : d.inventory.movementsTitle
          }
          action={
            selected ? (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={exportMovements}
                disabled={movements.length === 0}
              >
                <Download size={14} aria-hidden /> {d.inventory.exportMovements}
              </button>
            ) : undefined
          }
        >
          {!selected ? (
            <EmptyState message={d.inventory.selectProductHint} />
          ) : (
            <>
              {movementError ? <ErrorBanner message={movementError} /> : null}
              {write && !selected.archivedAt ? (
                <form className="form-card form-card-plain" onSubmit={submitMovement}>
                  <h3>{d.inventory.movementFormTitle}</h3>
                  <div className="form-grid">
                    <Field label={d.inventory.movementQuantity} required>
                      <input
                        className="input"
                        required
                        type="number"
                        step="1"
                        value={movementQty}
                        onChange={(e) => setMovementQty(e.target.value)}
                      />
                    </Field>
                    {warehouses.length > 0 ? (
                      <Field label={d.inventory.warehouse}>
                        <select
                          className="input"
                          value={movementWarehouseId}
                          onChange={(e) => setMovementWarehouseId(e.target.value)}
                        >
                          <option value="">{d.inventory.defaultWarehouse}</option>
                          {warehouses
                            .filter((w) => !w.archivedAt)
                            .map((w) => (
                              <option key={w.id} value={w.id}>
                                {w.name}
                                {w.isDefault ? ` (${d.inventory.isDefault})` : ""}
                              </option>
                            ))}
                        </select>
                      </Field>
                    ) : null}
                    <Field label={d.inventory.movementReason} required>
                      <input
                        className="input"
                        required
                        value={movementReason}
                        onChange={(e) => setMovementReason(e.target.value)}
                        placeholder={d.inventory.movementReasonPlaceholder}
                      />
                    </Field>
                    {Number(movementQty) > 0 ? (
                      <>
                        <Field label={d.inventory.lotNumber} hint={d.common.optional}>
                          <input
                            className="input"
                            value={movementLotNumber}
                            onChange={(e) => setMovementLotNumber(e.target.value)}
                          />
                        </Field>
                        <Field label={d.inventory.expiryDate} hint={d.common.optional}>
                          <input
                            className="input"
                            type="date"
                            value={movementExpiryDate}
                            onChange={(e) => setMovementExpiryDate(e.target.value)}
                          />
                        </Field>
                      </>
                    ) : null}
                  </div>
                  <div className="form-actions">
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={movementSaving || !movementQty || Number(movementQty) === 0}
                    >
                      {movementSaving ? d.common.saving : d.inventory.movementSubmit}
                    </button>
                  </div>
                </form>
              ) : null}
              <h3 className="sub-heading">{d.inventory.lotsTitle}</h3>
              {lotsError ? (
                <ErrorBanner
                  message={`${d.inventory.lotsLoadError} ${lotsError}`}
                  retryLabel={d.common.retry}
                  onRetry={() => void loadLots(selected.id)}
                />
              ) : lotsLoading ? (
                <Loading label={d.common.loading} />
              ) : lots.length === 0 ? (
                <EmptyState
                  message={
                    selected.trackLots
                      ? d.inventory.lotsEmpty
                      : d.inventory.lotsNotTracked
                  }
                />
              ) : (
                <ul className="mini-list">
                  {lots.map((lot) => {
                    const days = daysUntilExpiry(lot.expiryDate);
                    return (
                      <li key={lot.id}>
                        <div className="mini-main">
                          <span className="mini-title mono">
                            {lot.lotNumber || "—"}
                          </span>
                          <span className="mini-sub">
                            {lot.warehouseName ? `${lot.warehouseName} · ` : ""}
                            {lot.expiryDate
                              ? `${d.inventory.expiryDate} : ${formatDate(locale, lot.expiryDate)}`
                              : d.inventory.lotNoExpiry}
                            {days !== null
                              ? days < 0
                                ? ` · ${formatNumber(locale, Math.abs(days))} ${d.inventory.daysAgo}`
                                : ` · ${formatNumber(locale, days)} ${d.inventory.daysLeft}`
                              : ""}
                          </span>
                        </div>
                        <span className="mini-amount">
                          {formatNumber(locale, lot.quantity)}
                        </span>
                        {days === null ? (
                          <Badge tone="muted">{d.inventory.lotNoExpiry}</Badge>
                        ) : days < 0 ? (
                          <Badge tone="red">{d.inventory.lotExpired}</Badge>
                        ) : days <= 30 ? (
                          <Badge tone="amber">{d.inventory.lotExpiringSoon}</Badge>
                        ) : (
                          <Badge tone="green">{d.inventory.lotValid}</Badge>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <h3 className="sub-heading">{d.inventory.movementsTitle}</h3>
              {movementsLoading ? (
                <Loading label={d.common.loading} />
              ) : movements.length === 0 ? (
                <EmptyState message={d.inventory.movementsEmpty} />
              ) : (
                <ul className="mini-list">
                  {movements.map((m) => (
                    <li key={m.id}>
                      <span className={`qty ${m.quantity >= 0 ? "qty-in" : "qty-out"}`}>
                        {m.quantity > 0
                          ? `+${formatNumber(locale, m.quantity)}`
                          : formatNumber(locale, m.quantity)}
                      </span>
                      <div className="mini-main">
                        <span className="mini-title">{m.reason}</span>
                        <span className="mini-sub">
                          {m.warehouseName ? `${m.warehouseName} · ` : ""}
                          {formatDateTime(locale, m.createdAt)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Panel>

        <div className="stack">
          <Panel title={d.inventory.categoriesTitle}>
            {categoryError ? <ErrorBanner message={categoryError} /> : null}
            {manage ? (
              <form className="inline-form" onSubmit={submitCategory}>
                <input
                  className="input"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder={d.inventory.categoryName}
                  aria-label={d.inventory.categoryName}
                  required
                />
                <button type="submit" className="btn btn-primary" disabled={categorySaving}>
                  <Plus size={15} aria-hidden /> {d.inventory.newCategory}
                </button>
              </form>
            ) : null}
            {categories.length === 0 ? (
              <EmptyState message={d.inventory.categoriesEmpty} />
            ) : (
              <ul className="mini-list">
                {categories.map((c) => (
                  <li key={c.id}>
                    {renamingId === c.id ? (
                      <span className="inline-form inline-form-grow">
                        <input
                          className="input"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          aria-label={d.inventory.categoryName}
                          autoFocus
                        />
                        <button type="button" className="btn btn-primary btn-small" onClick={() => void submitRename(c.id)}>
                          {d.common.save}
                        </button>
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => setRenamingId(null)}>
                          {d.common.cancel}
                        </button>
                      </span>
                    ) : (
                      <>
                        <div className="mini-main">
                          <span className="mini-title">{c.name}</span>
                          <span className="mini-sub">
                            {formatNumber(locale, c.productCount)} {d.inventory.productCount}
                          </span>
                        </div>
                        {manage ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => {
                                setRenamingId(c.id);
                                setRenameValue(c.name);
                              }}
                            >
                              <Pencil size={14} aria-hidden /> {d.inventory.rename}
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-small btn-danger-ghost"
                              onClick={() => void deleteCategory(c)}
                              aria-label={`${d.inventory.deleteCategory} — ${c.name}`}
                            >
                              <Trash2 size={14} aria-hidden />
                            </button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {manage ? (
            <Panel title={d.inventory.importTitle}>
              <p className="muted-text">{d.inventory.importHint}</p>
              {importError ? <ErrorBanner message={importError} /> : null}
              {importResult ? (
                <div className="banner banner-success" role="status">
                  <span>
                    {formatNumber(locale, importResult.created)} {d.inventory.importCreated}
                    {importResult.errors.length > 0
                      ? ` · ${d.inventory.importServerErrors} : ${importResult.errors
                          .map(
                            (e) =>
                              `${d.inventory.importRow} ${e.fileRow}${e.sku ? ` (${e.sku})` : ""} — ${e.message}`,
                          )
                          .join(" ; ")}`
                      : ""}
                  </span>
                </div>
              ) : null}
              {warehouses.length > 0 ? (
                <Field label={d.inventory.importWarehouse}>
                  <select
                    className="input select-inline"
                    value={importWarehouseId}
                    onChange={(e) => setImportWarehouseId(e.target.value)}
                  >
                    <option value="">{d.inventory.defaultWarehouse}</option>
                    {warehouses
                      .filter((w) => !w.archivedAt)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {w.isDefault ? ` (${d.inventory.isDefault})` : ""}
                        </option>
                      ))}
                  </select>
                </Field>
              ) : null}
              <div className="toolbar-actions toolbar-actions-left">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => downloadCsv("nexora-products-template.csv", IMPORT_TEMPLATE)}
                >
                  <Download size={15} aria-hidden /> {d.inventory.downloadTemplate}
                </button>
                <label className="btn btn-ghost file-button">
                  <FileUp size={15} aria-hidden /> {d.inventory.chooseFile}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    className="visually-hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void onImportFile(file);
                    }}
                  />
                </label>
                {importFileName ? <span className="muted-text">{importFileName}</span> : null}
              </div>

              {importParsed?.missingHeaders ? (
                <ErrorBanner message={d.inventory.importMissingHeaders} />
              ) : null}
              {importParsed?.empty ? <ErrorBanner message={d.inventory.importEmptyFile} /> : null}

              {importParsed && importParsed.rows.length > 0 ? (
                <>
                  <h3 className="sub-heading">
                    {d.inventory.importPreview} — {formatNumber(locale, validImportRows.length)}{" "}
                    {d.inventory.importValidRows}
                    {invalidImportRows.length > 0
                      ? `, ${formatNumber(locale, invalidImportRows.length)} ${d.inventory.importInvalidRows}`
                      : ""}
                  </h3>
                  <div className="table-wrap table-wrap-preview">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>{d.inventory.importRow}</th>
                          <th>{d.common.name}</th>
                          <th>{d.inventory.sku}</th>
                          <th className="num">{d.inventory.unitPrice}</th>
                          <th className="num">{d.inventory.costPrice}</th>
                          <th className="num">{d.inventory.taxRate}</th>
                          <th className="num">{d.inventory.initialStock}</th>
                          <th className="num">{d.inventory.reorderLevel}</th>
                          <th>{d.inventory.category}</th>
                          <th>{d.inventory.trackLots}</th>
                          <th>{d.inventory.lotNumber}</th>
                          <th>{d.inventory.expiryDate}</th>
                          <th>{d.common.status}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importParsed.rows.map((r) => (
                          <tr key={r.fileRow} className={r.errors.length ? "row-error" : undefined}>
                            <td>{r.fileRow}</td>
                            <td>{r.input.name || "—"}</td>
                            <td className="mono">{r.input.sku || "—"}</td>
                            <td className="num">{formatMoney(locale, r.input.unitPrice)}</td>
                            <td className="num">
                              {r.input.costPrice !== undefined
                                ? formatMoney(locale, r.input.costPrice)
                                : "—"}
                            </td>
                            <td className="num">
                              {r.input.taxRate !== undefined
                                ? `${formatNumber(locale, r.input.taxRate)} %`
                                : "—"}
                            </td>
                            <td className="num">
                              {r.input.initialStock !== undefined
                                ? formatNumber(locale, r.input.initialStock)
                                : "—"}
                            </td>
                            <td className="num">
                              {r.input.reorderLevel !== undefined
                                ? formatNumber(locale, r.input.reorderLevel)
                                : "—"}
                            </td>
                            <td>{r.input.categoryName ?? "—"}</td>
                            <td>
                              {r.input.trackLots === undefined
                                ? "—"
                                : r.input.trackLots
                                  ? d.common.yes
                                  : d.common.no}
                            </td>
                            <td className="mono">{r.input.lotNumber ?? "—"}</td>
                            <td>
                              {r.input.expiryDate
                                ? formatDate(locale, r.input.expiryDate)
                                : "—"}
                            </td>
                            <td>
                              {r.errors.length === 0 ? (
                                <Badge tone="green">{d.inventory.statusActive}</Badge>
                              ) : (
                                <span className="cell-error">
                                  {r.errors.map((code) => d.inventory.importErrors[code]).join(" · ")}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setImportParsed(null);
                        setImportFileName("");
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      }}
                      disabled={importing}
                    >
                      {d.common.cancel}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void submitImport()}
                      disabled={importing || validImportRows.length === 0}
                    >
                      {importing ? d.inventory.importing : d.inventory.importSubmit}
                    </button>
                  </div>
                </>
              ) : null}
            </Panel>
          ) : null}
        </div>
      </div>

      <Warehouses
        d={d}
        locale={locale}
        role={role}
        organizationId={organizationId}
        notify={notify}
        onNavigate={onNavigate}
        onOpenCustomer={onOpenCustomer}
        onCreateReturn={onCreateReturn}
        warehouses={warehouses}
        products={products}
        onChanged={async () => {
          await Promise.all([loadProducts(), loadWarehouses()]);
        }}
      />
    </div>
  );
}
