/** Inventory section panel (split from Inventory.tsx); receives the
 * useInventory return value as `s` and renders verbatim JSX. */
import { Download } from "lucide-react";
import { formatDate, formatDateTime, formatNumber } from "../../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel } from "../ui";
import { daysUntilExpiry } from "./model";
import type { useInventory } from "./useInventory";

export default function MovementsPanel({ s }: { s: ReturnType<typeof useInventory> }) {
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
    </>
  );
}
