/** Inventory section panel (split from Inventory.tsx); receives the
 * useInventory return value as `s` and renders verbatim JSX. */
import { Download, FileUp, Pencil, Plus, Trash2 } from "lucide-react";
import { IMPORT_TEMPLATE, downloadCsv } from "../../lib/csv";
import { formatDate, formatMoney, formatNumber } from "../../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Panel } from "../ui";
import type { useInventory } from "./useInventory";

export default function CategoriesImportPanels({ s }: { s: ReturnType<typeof useInventory> }) {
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
    </>
  );
}
