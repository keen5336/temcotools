ALTER TABLE "WmsInventoryItem"
  ADD COLUMN "supplement" JSONB,
  ADD COLUMN "reportPending" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "FinalsLpnReview" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "reportId" TEXT NOT NULL,
  "manifestItemId" TEXT NOT NULL,
  "amendmentCount" INTEGER NOT NULL,
  "userId" TEXT NOT NULL,
  "candidates" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "FinalsLpnReview_expiresAt_idx" ON "FinalsLpnReview"("expiresAt");
