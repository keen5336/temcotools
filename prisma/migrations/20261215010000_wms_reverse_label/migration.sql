CREATE TABLE "WmsReverseLabel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "lpn" TEXT NOT NULL,
    "activeLpn" TEXT,
    "orderNumber" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "priorStatus" TEXT NOT NULL,
    "inventoryUpdatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "requestDate" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "wmsRow" JSONB NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "generatedAt" TIMESTAMP(3),
    "zpl" TEXT,
    "reportSyncId" TEXT,
    "reportNote" TEXT
);
CREATE UNIQUE INDEX "WmsReverseLabel_activeLpn_key" ON "WmsReverseLabel"("activeLpn");
CREATE INDEX "WmsReverseLabel_state_createdAt_idx" ON "WmsReverseLabel"("state", "createdAt");
