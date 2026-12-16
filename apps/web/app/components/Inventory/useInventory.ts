/** Inventory state, data loading and handlers (split from Inventory.tsx).
 * The component and its section panels consume this hook's return
 * value; behaviour is unchanged from the original single file. */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, canManage, canWrite, errorMessage, type Category, type Product, type ProductLot, type StockMovement, type Warehouse } from "../../lib/api";
import { datedFilename, downloadCsv, parseProductImport, toCsv, type ParsedImport } from "../../lib/csv";
import { formatNumber } from "../../lib/format";
import { enqueue, isOnline, type QueuedStockMovement } from "../../lib/offline";
import { type SectionProps } from "../ui";
import { type ProductForm, EMPTY_FORM } from "./model";

export function useInventory(props: SectionProps) {
  const { d, locale, role, organizationId, notify, onNavigate, onOpenCustomer, onCreateReturn } = props;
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
  return {
    d,
    locale,
    role,
    organizationId,
    notify,
    onNavigate,
    onOpenCustomer,
    onCreateReturn,
    write,
    manage,
    products,
    setProducts,
    categories,
    setCategories,
    warehouses,
    setWarehouses,
    warehouseFilter,
    setWarehouseFilter,
    loading,
    setLoading,
    error,
    setError,
    search,
    setSearch,
    categoryFilter,
    setCategoryFilter,
    showArchived,
    setShowArchived,
    formOpen,
    setFormOpen,
    editing,
    setEditing,
    form,
    setForm,
    formError,
    setFormError,
    saving,
    setSaving,
    selectedId,
    setSelectedId,
    movements,
    setMovements,
    movementsLoading,
    setMovementsLoading,
    movementQty,
    setMovementQty,
    movementReason,
    setMovementReason,
    movementWarehouseId,
    setMovementWarehouseId,
    movementError,
    setMovementError,
    movementSaving,
    setMovementSaving,
    movementLotNumber,
    setMovementLotNumber,
    movementExpiryDate,
    setMovementExpiryDate,
    lots,
    setLots,
    lotsLoading,
    setLotsLoading,
    lotsError,
    setLotsError,
    newCategory,
    setNewCategory,
    categoryError,
    setCategoryError,
    categorySaving,
    setCategorySaving,
    renamingId,
    setRenamingId,
    renameValue,
    setRenameValue,
    importParsed,
    setImportParsed,
    importFileName,
    setImportFileName,
    importing,
    setImporting,
    importResult,
    setImportResult,
    importError,
    setImportError,
    importWarehouseId,
    setImportWarehouseId,
    fileInputRef,
    loadCategories,
    loadWarehouses,
    loadProducts,
    loadAll,
    visibleProducts,
    selected,
    loadMovements,
    loadLots,
    selectProduct,
    openCreate,
    openEdit,
    submitProduct,
    archiveProduct,
    restoreProduct,
    submitMovement,
    submitCategory,
    submitRename,
    deleteCategory,
    exportProducts,
    exportMovements,
    onImportFile,
    submitImport,
    validImportRows,
    invalidImportRows,
  };
}
