-- CreateTable
CREATE TABLE "FinalsReport" (
    "id" TEXT NOT NULL,
    "dispatchDate" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "manifestSnapshotId" TEXT NOT NULL,
    "manifestRevision" INTEGER NOT NULL,
    "inventorySyncId" TEXT,
    "laneSource" TEXT NOT NULL DEFAULT 'staging_rules',
    "skippedServiceCount" INTEGER NOT NULL DEFAULT 0,
    "skippedNoLpnCount" INTEGER NOT NULL DEFAULT 0,
    "amendmentCount" INTEGER NOT NULL DEFAULT 0,
    "amendedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinalsReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinalsItem" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "routeCode" TEXT NOT NULL,
    "driverName" TEXT,
    "stopNumber" INTEGER NOT NULL,
    "customerOrderNumber" TEXT NOT NULL,
    "dwoNumber" TEXT,
    "clientName" TEXT NOT NULL,
    "lpn" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "trackingNumber" TEXT,
    "vendor" TEXT,
    "inventoryStatus" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "finalizedMethod" TEXT,
    "finalizedByUserId" TEXT,
    "manualNote" TEXT,
    "addedInAmendment" INTEGER NOT NULL DEFAULT 0,
    "removedInAmendment" INTEGER,

    CONSTRAINT "FinalsItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinalsScanLog" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "itemId" TEXT,
    "lane" TEXT,
    "scannedValue" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "message" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinalsScanLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinalsAmendment" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "amendmentNumber" INTEGER NOT NULL,
    "fromManifestRevision" INTEGER NOT NULL,
    "toManifestRevision" INTEGER NOT NULL,
    "addedCount" INTEGER NOT NULL DEFAULT 0,
    "removedCount" INTEGER NOT NULL DEFAULT 0,
    "movedLaneCount" INTEGER NOT NULL DEFAULT 0,
    "summaryJson" JSONB,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinalsAmendment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FinalsReport_dispatchDate_createdAt_idx" ON "FinalsReport"("dispatchDate", "createdAt");

-- CreateIndex
CREATE INDEX "FinalsReport_archivedAt_createdAt_idx" ON "FinalsReport"("archivedAt", "createdAt");

-- CreateIndex
CREATE INDEX "FinalsItem_reportId_lane_idx" ON "FinalsItem"("reportId", "lane");

-- CreateIndex
CREATE INDEX "FinalsItem_reportId_lpn_idx" ON "FinalsItem"("reportId", "lpn");

-- CreateIndex
CREATE INDEX "FinalsItem_reportId_finalizedAt_idx" ON "FinalsItem"("reportId", "finalizedAt");

-- CreateIndex
CREATE INDEX "FinalsItem_reportId_removedInAmendment_idx" ON "FinalsItem"("reportId", "removedInAmendment");

-- CreateIndex
CREATE INDEX "FinalsScanLog_reportId_createdAt_idx" ON "FinalsScanLog"("reportId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinalsAmendment_reportId_amendmentNumber_key" ON "FinalsAmendment"("reportId", "amendmentNumber");

-- CreateIndex
CREATE INDEX "FinalsAmendment_reportId_createdAt_idx" ON "FinalsAmendment"("reportId", "createdAt");

-- AddForeignKey
ALTER TABLE "FinalsReport" ADD CONSTRAINT "FinalsReport_manifestSnapshotId_fkey" FOREIGN KEY ("manifestSnapshotId") REFERENCES "RouteManifestSnapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsReport" ADD CONSTRAINT "FinalsReport_inventorySyncId_fkey" FOREIGN KEY ("inventorySyncId") REFERENCES "WmsInventorySync"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsReport" ADD CONSTRAINT "FinalsReport_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsItem" ADD CONSTRAINT "FinalsItem_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "FinalsReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsItem" ADD CONSTRAINT "FinalsItem_finalizedByUserId_fkey" FOREIGN KEY ("finalizedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsScanLog" ADD CONSTRAINT "FinalsScanLog_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "FinalsReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsScanLog" ADD CONSTRAINT "FinalsScanLog_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "FinalsItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsScanLog" ADD CONSTRAINT "FinalsScanLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsAmendment" ADD CONSTRAINT "FinalsAmendment_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "FinalsReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalsAmendment" ADD CONSTRAINT "FinalsAmendment_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
