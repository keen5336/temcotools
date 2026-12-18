BEGIN;
SET LOCAL lock_timeout='5s';
-- AlterTable
ALTER TABLE "PropertyUnit" ADD COLUMN     "lastDeliveryDate" TEXT;

-- AlterTable
ALTER TABLE "PropertyAuditLine" ADD COLUMN     "labelDate" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "labelKind" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "labelReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "labelSerial" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "PropertyLabelJob" (
    "id" TEXT NOT NULL,
    "lpn" TEXT NOT NULL,
    "auditId" TEXT,
    "observationId" TEXT,
    "operatorId" TEXT NOT NULL,
    "printerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "deliveryDate" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "automatic" BOOLEAN NOT NULL,
    "test" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "PropertyLabelJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PropertyLabelJob_lpn_createdAt_idx" ON "PropertyLabelJob"("lpn", "createdAt");

-- CreateIndex
CREATE INDEX "PropertyLabelJob_auditId_lpn_idx" ON "PropertyLabelJob"("auditId", "lpn");

COMMIT;
