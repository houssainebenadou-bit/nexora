/** Backup import phase: warehouses, categories, products, levels, lots, movements (split from backup.service.ts).
 * Runs inside the import transaction, in phase order. */
import { BackupImportContext } from './import-context';
import { reqMoney } from './validation-helpers';
import { randomUUID } from 'crypto';

export async function importCatalog(ctx: BackupImportContext): Promise<void> {
  const { tx, auth, data, organizationId, remap, newId, ref, date, dateOrNull } = ctx;
  // Warehouses: exactly one default (first flagged, else first,
  // else a fresh Main warehouse).
  const warehouseRows = data.warehouses.map((w) => ({
    id: newId(w.id as string),
    organizationId,
    name: w.name as string,
    code: (w.code as string | null) ?? null,
    isDefault: false,
    archivedAt: dateOrNull(w.archivedAt),
    createdAt: date(w.createdAt),
    updatedAt: date(w.updatedAt),
  }));
  let defaultWarehouseId: string;
  if (warehouseRows.length === 0) {
    const created = await tx.warehouse.create({
      data: { organizationId, name: 'Main warehouse', isDefault: true },
    });
    defaultWarehouseId = created.id;
  } else {
    const flagged = data.warehouses.findIndex(
      (w) => w.isDefault === true && !w.archivedAt,
    );
    const defaultIndex = flagged >= 0 ? flagged : 0;
    warehouseRows[defaultIndex].isDefault = true;
    warehouseRows[defaultIndex].archivedAt = null;
    defaultWarehouseId = warehouseRows[defaultIndex].id;
    await tx.warehouse.createMany({ data: warehouseRows });
  }

  if (data.categories.length > 0) {
    await tx.category.createMany({
      data: data.categories.map((c) => ({
        id: newId(c.id as string),
        organizationId,
        name: c.name as string,
        createdAt: date(c.createdAt),
      })),
    });
  }
  if (data.products.length > 0) {
    await tx.product.createMany({
      data: data.products.map((p) => ({
        id: newId(p.id as string),
        organizationId,
        categoryId: ref(p.categoryId),
        name: p.name as string,
        sku: p.sku as string,
        unitPrice: reqMoney(p, 'unitPrice', 'products'),
        costPrice:
          p.costPrice !== undefined ? reqMoney(p, 'costPrice', 'products') : '0.00',
        taxRate: (p.taxRate as number | undefined) ?? 20,
        stock: p.stock as number,
        reorderLevel: (p.reorderLevel as number | undefined) ?? 5,
        trackLots: p.trackLots === true,
        archivedAt: dateOrNull(p.archivedAt),
        createdAt: date(p.createdAt),
        updatedAt: date(p.updatedAt),
      })),
    });
  }

  // Levels from the backup, plus a default-warehouse level for any
  // product that had none (quantity = its cached stock).
  const productsWithLevels = new Set(
    data.stockLevels.map((l) => l.productId as string),
  );
  const levelRows = data.stockLevels.map((l) => ({
    id: newId(l.id as string),
    organizationId,
    productId: newId(l.productId as string),
    warehouseId: newId(l.warehouseId as string),
    quantity: l.quantity as number,
  }));
  for (const product of data.products) {
    if (!productsWithLevels.has(product.id as string)) {
      levelRows.push({
        id: randomUUID(),
        organizationId,
        productId: newId(product.id as string),
        warehouseId: defaultWarehouseId,
        quantity: product.stock as number,
      });
    }
  }
  if (levelRows.length > 0) {
    await tx.stockLevel.createMany({ data: levelRows });
  }

  // Lots (remapped), plus LEGACY lots for trackLots products the
  // backup carried without lots, so the lot invariant holds.
  const lotRows = data.lots.map((l) => ({
    id: newId(l.id as string),
    organizationId,
    productId: newId(l.productId as string),
    warehouseId: newId(l.warehouseId as string),
    lotNumber: l.lotNumber as string,
    expiryDate: dateOrNull(l.expiryDate),
    quantity: l.quantity as number,
    receivedAt: date(l.receivedAt),
    createdAt: date(l.createdAt),
    updatedAt: date(l.updatedAt),
  }));
  const productsWithImportedLots = new Set(
    data.lots.map((l) => l.productId as string),
  );
  for (const product of data.products) {
    if (product.trackLots !== true) continue;
    if (productsWithImportedLots.has(product.id as string)) continue;
    for (const level of levelRows) {
      if (level.productId !== newId(product.id as string)) continue;
      if (level.quantity <= 0) continue;
      lotRows.push({
        id: randomUUID(),
        organizationId,
        productId: level.productId,
        warehouseId: level.warehouseId,
        lotNumber: 'LEGACY',
        expiryDate: null,
        quantity: level.quantity,
        receivedAt: undefined,
        createdAt: undefined,
        updatedAt: undefined,
      });
    }
  }
  if (lotRows.length > 0) {
    await tx.lot.createMany({ data: lotRows });
  }

  if (data.movements.length > 0) {
    await tx.stockMovement.createMany({
      data: data.movements.map((m) => ({
        id: newId(m.id as string),
        organizationId,
        productId: newId(m.productId as string),
        warehouseId: ref(m.warehouseId),
        transferGroupId: (m.transferGroupId as string | null) ?? null,
        quantity: m.quantity as number,
        reason: m.reason as string,
        createdAt: date(m.createdAt),
      })),
    });
  }
  ctx.defaultWarehouseId = defaultWarehouseId;
}
