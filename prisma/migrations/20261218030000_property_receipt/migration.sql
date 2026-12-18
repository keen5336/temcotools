BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE "PropertyUnit" ADD COLUMN "receivedDate" TEXT;
ALTER TABLE "PropertyAuditLine" ADD COLUMN "receivedDate" TEXT;

-- Backfill only the original baseline. Never infer a receipt from an ASN or the import timestamp.
UPDATE "PropertyUnit" AS u SET "receivedDate" = w."receivedDate"
FROM "WmsInventoryItem" AS w
WHERE u.lpn = w.lpn AND u."orderNumber" = w."orderNumber" AND u.sku = w.sku
  AND NOT w."asnOnly" AND NOT w."reportPending" AND w."receivedDate" ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$';
UPDATE "PropertyAuditLine" AS l SET "receivedDate" = u."receivedDate"
FROM "PropertyUnit" AS u, "PropertyAudit" AS a
WHERE a.id = l."auditId" AND a.mode = 'baseline' AND u.id = l."unitId"
  AND u."orderNumber" = l."orderNumber" AND u.sku = l.sku;
COMMIT;
