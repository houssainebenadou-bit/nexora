"use client";

/** Inventory section: composition only. State/handlers live in
 * ./useInventory, types/helpers in ./model, panels in sibling
 * files. Split from the original Inventory.tsx without behaviour
 * change; the default export and props are unchanged. */
import { OfflineQueuePanel } from "../Offline";
import { ErrorBanner, type SectionProps } from "../ui";
import Warehouses from "../Warehouses";
import { useInventory } from "./useInventory";
import ProductsPanel from "./ProductsPanel";
import MovementsPanel from "./MovementsPanel";
import CategoriesImportPanels from "./CategoriesImportPanels";

export default function Inventory(props: SectionProps) {
  const s = useInventory(props);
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

      <ProductsPanel s={s} />

      <div className="grid-2">
        <MovementsPanel s={s} />

        <CategoriesImportPanels s={s} />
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
