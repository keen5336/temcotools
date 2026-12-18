BEGIN;
ALTER TABLE "WmsInventoryItem" ADD COLUMN "serialNumber" TEXT NOT NULL DEFAULT '';
-- Match the scanner's normalized keys without rewriting the printed values.
CREATE INDEX "WmsInventoryItem_report_serial_key" ON "WmsInventoryItem"
  (upper(regexp_replace("serialNumber", '[[:space:]-]', '', 'g'))) WHERE "serialNumber" <> '';
CREATE INDEX "WmsInventoryItem_asn_serial_key" ON "WmsInventoryItem"
  (upper(regexp_replace("asn"->>'serialNumber', '[[:space:]-]', '', 'g'))) WHERE "asn" IS NOT NULL;
COMMIT;
