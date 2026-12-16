-- NEXORA round 3: delivery notes (bon de livraison), expiry/lot
-- tracking, expenses & treasury.
-- Hand-written to match prisma/schema.prisma exactly, including the
-- backfill that keeps SUM(Lot.quantity per product+warehouse) =
-- StockLevel.quantity for lot-tracked products.

-- CreateEnum
CREATE TYPE "DeliveryNoteStatus" AS ENUM ('PREPARED', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('RENT', 'SALARIES', 'UTILITIES', 'TRANSPORT', 'MARKETING', 'TAXES', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK', 'CARD');

-- AlterTable: lot tracking flag (existing products: off)
ALTER TABLE "Product" ADD COLUMN "trackLots" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: FEFO allocations consumed by an order line (nullable)
ALTER TABLE "SalesOrderItem" ADD COLUMN "lotAllocations" JSONB;

-- CreateTable
CREATE TABLE "DeliveryNote" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "status" "DeliveryNoteStatus" NOT NULL DEFAULT 'PREPARED',
    "warehouseId" TEXT,
    "warehouseName" TEXT,
    "customerName" TEXT NOT NULL,
    "recipientName" TEXT NOT NULL,
    "deliveryAddress" TEXT,
    "deliveryDate" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "receivedBy" TEXT,
    "items" JSONB NOT NULL,
    "customerSnapshot" JSONB NOT NULL,
    "orgSnapshot" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryNoteCounter" (
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "lastNumber" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DeliveryNoteCounter_pkey" PRIMARY KEY ("organizationId", "year")
);

-- CreateTable
CREATE TABLE "Lot" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "lotNumber" TEXT NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "supplierId" TEXT,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable: dated purchase-receipt ledger (treasury cash estimate)
CREATE TABLE "PurchaseReceipt" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "warehouseId" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseReceipt_pkey" PRIMARY KEY ("id")
);

-- Backfill: legacy lots (no expiry) for lot-tracked products only.
-- trackLots defaults to false, so on a pre-round-3 database this
-- inserts nothing; it is written safely for databases where the flag
-- was already set (e.g. restored backups). One LEGACY lot per
-- product+warehouse level with stock, so the lot invariant holds.
INSERT INTO "Lot" ("id", "organizationId", "productId", "warehouseId", "lotNumber", "expiryDate", "quantity", "receivedAt", "createdAt", "updatedAt")
SELECT 'lot_' || md5(sl."productId" || sl."warehouseId"), sl."organizationId", sl."productId", sl."warehouseId", 'LEGACY', NULL, sl."quantity", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "StockLevel" AS sl
JOIN "Product" AS p ON p."id" = sl."productId" AND p."trackLots" = true
WHERE sl."quantity" > 0
ON CONFLICT ("id") DO NOTHING;

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryNote_orderId_key" ON "DeliveryNote"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryNote_organizationId_number_key" ON "DeliveryNote"("organizationId", "number");

-- CreateIndex
CREATE INDEX "DeliveryNote_organizationId_status_createdAt_idx" ON "DeliveryNote"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "DeliveryNote_organizationId_orderId_idx" ON "DeliveryNote"("organizationId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Lot_organizationId_productId_warehouseId_lotNumber_expiryDate_key" ON "Lot"("organizationId", "productId", "warehouseId", "lotNumber", "expiryDate");

-- CreateIndex
CREATE INDEX "Lot_organizationId_productId_warehouseId_idx" ON "Lot"("organizationId", "productId", "warehouseId");

-- CreateIndex
CREATE INDEX "Lot_organizationId_expiryDate_idx" ON "Lot"("organizationId", "expiryDate");

-- CreateIndex
CREATE INDEX "Lot_productId_warehouseId_idx" ON "Lot"("productId", "warehouseId");

-- CreateIndex
CREATE INDEX "Expense_organizationId_date_idx" ON "Expense"("organizationId", "date");

-- CreateIndex
CREATE INDEX "Expense_organizationId_category_date_idx" ON "Expense"("organizationId", "category", "date");

-- CreateIndex
CREATE INDEX "Expense_organizationId_supplierId_idx" ON "Expense"("organizationId", "supplierId");

-- AddForeignKey
ALTER TABLE "DeliveryNote" ADD CONSTRAINT "DeliveryNote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryNote" ADD CONSTRAINT "DeliveryNote_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryNote" ADD CONSTRAINT "DeliveryNote_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryNoteCounter" ADD CONSTRAINT "DeliveryNoteCounter_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lot" ADD CONSTRAINT "Lot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lot" ADD CONSTRAINT "Lot_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lot" ADD CONSTRAINT "Lot_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "PurchaseReceipt_organizationId_createdAt_idx" ON "PurchaseReceipt"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "PurchaseReceipt_purchaseOrderId_idx" ON "PurchaseReceipt"("purchaseOrderId");

-- AddForeignKey
ALTER TABLE "PurchaseReceipt" ADD CONSTRAINT "PurchaseReceipt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
