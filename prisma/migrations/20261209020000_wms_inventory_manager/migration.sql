-- CreateTable
CREATE TABLE "WmsInventoryItem" (
    "lpn" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "receivedDate" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WmsInventoryItem_pkey" PRIMARY KEY ("lpn")
);

-- CreateTable
CREATE TABLE "WmsInventorySync" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "totalRows" INTEGER NOT NULL,
    "uniqueLpns" INTEGER NOT NULL,
    "insertedCount" INTEGER NOT NULL,
    "updatedCount" INTEGER NOT NULL,
    "unchangedCount" INTEGER NOT NULL,
    "duplicateCount" INTEGER NOT NULL,
    "skippedBlankCount" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "syncedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WmsInventorySync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WmsInventoryItem_status_idx" ON "WmsInventoryItem"("status");

-- CreateIndex
CREATE INDEX "WmsInventoryItem_orderNumber_idx" ON "WmsInventoryItem"("orderNumber");

-- CreateIndex
CREATE INDEX "WmsInventoryItem_sku_idx" ON "WmsInventoryItem"("sku");

-- CreateIndex
CREATE INDEX "WmsInventoryItem_orderNumber_sku_idx" ON "WmsInventoryItem"("orderNumber", "sku");

-- CreateIndex
CREATE INDEX "WmsInventoryItem_vendor_idx" ON "WmsInventoryItem"("vendor");

-- CreateIndex
CREATE INDEX "WmsInventoryItem_receivedDate_idx" ON "WmsInventoryItem"("receivedDate");

-- CreateIndex
CREATE INDEX "WmsInventorySync_createdAt_idx" ON "WmsInventorySync"("createdAt");

-- AddForeignKey
ALTER TABLE "WmsInventorySync" ADD CONSTRAINT "WmsInventorySync_syncedByUserId_fkey" FOREIGN KEY ("syncedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
