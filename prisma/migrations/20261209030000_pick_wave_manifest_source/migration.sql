-- AlterTable
ALTER TABLE "PickWave" ADD COLUMN "dispatchDate" TEXT,
ADD COLUMN "manifestSnapshotId" TEXT,
ADD COLUMN "inventorySyncId" TEXT;

-- CreateIndex
CREATE INDEX "PickWave_manifestSnapshotId_inventorySyncId_idx" ON "PickWave"("manifestSnapshotId", "inventorySyncId");

-- AddForeignKey
ALTER TABLE "PickWave" ADD CONSTRAINT "PickWave_manifestSnapshotId_fkey" FOREIGN KEY ("manifestSnapshotId") REFERENCES "RouteManifestSnapshot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PickWave" ADD CONSTRAINT "PickWave_inventorySyncId_fkey" FOREIGN KEY ("inventorySyncId") REFERENCES "WmsInventorySync"("id") ON DELETE SET NULL ON UPDATE CASCADE;
