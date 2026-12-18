CREATE TABLE "DmpSync" (
    "id" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "active" TEXT,
    "phase" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "deferred" JSONB NOT NULL
);
CREATE UNIQUE INDEX "DmpSync_active_key" ON "DmpSync"("active");
CREATE INDEX "DmpSync_startedAt_idx" ON "DmpSync"("startedAt");

CREATE TABLE "DmpSyncJob" (
    "id" TEXT PRIMARY KEY,
    "syncId" TEXT NOT NULL REFERENCES "DmpSync"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "ordinal" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "error" TEXT,
    "result" JSONB
);
CREATE UNIQUE INDEX "DmpSyncJob_syncId_kind_query_key" ON "DmpSyncJob"("syncId", "kind", "query");
CREATE INDEX "DmpSyncJob_syncId_ordinal_idx" ON "DmpSyncJob"("syncId", "ordinal");

CREATE TABLE "DmpDelivery" (
    "referenceId" TEXT PRIMARY KEY,
    "orderNumber" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "syncId" TEXT NOT NULL,
    "observation" JSONB NOT NULL
);
CREATE INDEX "DmpDelivery_orderNumber_day_idx" ON "DmpDelivery"("orderNumber", "day");
CREATE INDEX "DmpDelivery_day_outcome_idx" ON "DmpDelivery"("day", "outcome");
