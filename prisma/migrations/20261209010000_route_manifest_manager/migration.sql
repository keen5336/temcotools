-- CreateTable
CREATE TABLE "RouteManifestSnapshot" (
    "id" TEXT NOT NULL,
    "manifestDate" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "sourceLabel" TEXT NOT NULL DEFAULT 'Route Planner',
    "routeCount" INTEGER NOT NULL,
    "stopCount" INTEGER NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "physicalCount" INTEGER NOT NULL,
    "serviceCount" INTEGER NOT NULL,
    "addedCount" INTEGER NOT NULL DEFAULT 0,
    "removedCount" INTEGER NOT NULL DEFAULT 0,
    "movedCount" INTEGER NOT NULL DEFAULT 0,
    "changedCount" INTEGER NOT NULL DEFAULT 0,
    "routesJson" JSONB NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouteManifestSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteManifestItem" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "rowIndex" INTEGER NOT NULL,
    "routeCode" TEXT NOT NULL,
    "routeId" TEXT,
    "resourceKey" TEXT,
    "driverName" TEXT,
    "stopNumber" INTEGER NOT NULL,
    "stopType" TEXT NOT NULL,
    "serviceType" TEXT NOT NULL,
    "orderKey" TEXT,
    "customerOrderNumber" TEXT NOT NULL,
    "dwoNumber" TEXT,
    "msnNumber" TEXT,
    "clientName" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "eta" TEXT,
    "etd" TEXT,
    "sku" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "isServiceOrAccessory" BOOLEAN NOT NULL DEFAULT false,
    "itemKey" TEXT NOT NULL,
    "lpn" TEXT,

    CONSTRAINT "RouteManifestItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RouteManifestSnapshot_manifestDate_revision_key" ON "RouteManifestSnapshot"("manifestDate", "revision");

-- CreateIndex
CREATE INDEX "RouteManifestSnapshot_manifestDate_createdAt_idx" ON "RouteManifestSnapshot"("manifestDate", "createdAt");

-- CreateIndex
CREATE INDEX "RouteManifestSnapshot_contentHash_idx" ON "RouteManifestSnapshot"("contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "RouteManifestItem_snapshotId_rowIndex_key" ON "RouteManifestItem"("snapshotId", "rowIndex");

-- CreateIndex
CREATE INDEX "RouteManifestItem_snapshotId_routeCode_idx" ON "RouteManifestItem"("snapshotId", "routeCode");

-- CreateIndex
CREATE INDEX "RouteManifestItem_snapshotId_customerOrderNumber_idx" ON "RouteManifestItem"("snapshotId", "customerOrderNumber");

-- CreateIndex
CREATE INDEX "RouteManifestItem_snapshotId_itemKey_idx" ON "RouteManifestItem"("snapshotId", "itemKey");

-- CreateIndex
CREATE INDEX "RouteManifestItem_snapshotId_isServiceOrAccessory_idx" ON "RouteManifestItem"("snapshotId", "isServiceOrAccessory");

-- AddForeignKey
ALTER TABLE "RouteManifestSnapshot" ADD CONSTRAINT "RouteManifestSnapshot_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteManifestItem" ADD CONSTRAINT "RouteManifestItem_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "RouteManifestSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
