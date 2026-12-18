-- CreateTable
CREATE TABLE "PropertyUnit" (
    "id" TEXT NOT NULL,
    "lpn" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "serialNumber" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastAuditId" TEXT NOT NULL,
    "unverifiedSince" TIMESTAMP(3),

    CONSTRAINT "PropertyUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyAudit" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "active" TEXT,
    "dispatchDate" TEXT,
    "sourceWaveId" TEXT,
    "sources" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedBy" TEXT NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "finishedBy" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "PropertyAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyAuditLine" (
    "auditId" TEXT NOT NULL,
    "lpn" TEXT NOT NULL,
    "unitId" TEXT,
    "expected" BOOLEAN NOT NULL,
    "previousSeenAt" TIMESTAMP(3),
    "orderNumber" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "serialNumber" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "wmsStatus" TEXT NOT NULL,
    "route" TEXT NOT NULL DEFAULT '',
    "lane" TEXT NOT NULL DEFAULT '',
    "delivery" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "PropertyAuditLine_pkey" PRIMARY KEY ("auditId","lpn")
);

-- CreateTable
CREATE TABLE "PropertyObservation" (
    "id" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "unitId" TEXT,
    "lpn" TEXT,
    "value" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceScanId" TEXT,
    "operatorId" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PropertyObservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PropertyUnit_lpn_key" ON "PropertyUnit"("lpn");

-- CreateIndex
CREATE INDEX "PropertyUnit_orderNumber_idx" ON "PropertyUnit"("orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyAudit_active_key" ON "PropertyAudit"("active");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyAudit_sourceWaveId_key" ON "PropertyAudit"("sourceWaveId");

-- CreateIndex
CREATE INDEX "PropertyAudit_startedAt_idx" ON "PropertyAudit"("startedAt");

-- CreateIndex
CREATE INDEX "PropertyAuditLine_unitId_idx" ON "PropertyAuditLine"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyObservation_sourceScanId_key" ON "PropertyObservation"("sourceScanId");

-- CreateIndex
CREATE INDEX "PropertyObservation_auditId_observedAt_idx" ON "PropertyObservation"("auditId", "observedAt");

-- CreateIndex
CREATE INDEX "PropertyObservation_unitId_observedAt_idx" ON "PropertyObservation"("unitId", "observedAt");

-- AddForeignKey
ALTER TABLE "PropertyAuditLine" ADD CONSTRAINT "PropertyAuditLine_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "PropertyAudit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyAuditLine" ADD CONSTRAINT "PropertyAuditLine_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PropertyUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyObservation" ADD CONSTRAINT "PropertyObservation_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "PropertyAudit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyObservation" ADD CONSTRAINT "PropertyObservation_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PropertyUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
