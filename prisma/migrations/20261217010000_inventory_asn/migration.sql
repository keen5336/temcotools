ALTER TABLE "WmsInventoryItem"
  ADD COLUMN "asn" JSONB,
  ADD COLUMN "asnOnly" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "asnOpen" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "asnLastSeenAt" TIMESTAMP(3);
CREATE INDEX "WmsInventoryItem_asnOpen_asnOnly_idx" ON "WmsInventoryItem" ("asnOpen", "asnOnly");
ALTER TABLE "WmsInventorySync" ADD COLUMN "asnSummary" JSONB;
