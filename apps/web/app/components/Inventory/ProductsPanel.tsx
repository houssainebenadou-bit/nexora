/** Inventory section panel (split from Inventory.tsx); receives the
 * useInventory return value as `s` and renders verbatim JSX. */
import { Archive, Download, History, Pencil, Plus, RotateCcw, Search } from "lucide-react";
import { formatMoney, formatNumber } from "../../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel } from "../ui";
import { warehouseQty } from "../Warehouses";
import { TAX_RATES } from "./model";
import type { useInventory } from "./useInventory";

export default function ProductsPanel({ s }: { s: ReturnType<typeof useInventory> }) {
  const {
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
  } = s;
  return (
    <>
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
                  {write ? <th className="num">{d.inventory.costPrice}</th> : null}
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
                    {write ? (
                      <td className="num">{formatMoney(locale, p.costPrice)}</td>
                    ) : null}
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
    </>
  );
}
