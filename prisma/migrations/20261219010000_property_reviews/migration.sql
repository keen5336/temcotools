CREATE TABLE "PropertyReviewEvent" (
 "id" TEXT PRIMARY KEY, "auditId" TEXT NOT NULL, "identity" TEXT NOT NULL,
 "lpn" TEXT NOT NULL, "topic" TEXT NOT NULL, "evidence" TEXT NOT NULL,
 "action" TEXT NOT NULL, "owner" TEXT NOT NULL, "note" TEXT NOT NULL,
 "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL, "until" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PropertyReviewEvent_identity_createdAt_idx" ON "PropertyReviewEvent"("identity","createdAt");
CREATE INDEX "PropertyReviewEvent_auditId_idx" ON "PropertyReviewEvent"("auditId");
CREATE TABLE "PropertyReviewSnapshot" ("auditId" TEXT PRIMARY KEY, "receipts" JSONB NOT NULL, "unmatched" JSONB);

-- Freeze additional receipt evidence for pre-release walks only when the
-- exact inventory sync is still available. Never backfill from a later report.
WITH walks AS MATERIALIZED (
 SELECT a.id,a.sources,COALESCE(to_char(p."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Chicago','YYYY-MM-DD'),a.sources->>'day') AS since
 FROM "PropertyAudit" a LEFT JOIN "PropertyAudit" p ON p.id=a.sources->>'previousAudit'
 WHERE a.mode='walk' AND a.sources->>'inventoryId'=(SELECT id FROM "WmsInventorySync" ORDER BY "createdAt" DESC LIMIT 1)
), orders AS MATERIALIZED (
 SELECT a.id,d."orderNumber" AS num FROM walks a JOIN "DmpDelivery" d ON d."syncId"=a.sources->>'dmpId'
 UNION
 SELECT a.id,r->>'customerOrderNumber' FROM walks a JOIN "SthSync" s ON s.id=a.sources->>'sthId',
 jsonb_array_elements(s.state->'rows') r
), receipts AS (
 SELECT a.id,i.lpn,i."orderNumber",i.sku,i."serialNumber",i."trackingNumber",i."receivedDate"
 FROM walks a JOIN "WmsInventoryItem" i ON i."receivedDate" BETWEEN '2000-01-01' AND a.sources->>'day'
 LEFT JOIN orders o ON o.id=a.id AND o.num=i."orderNumber"
 WHERE NOT i."asnOnly" AND NOT i."reportPending" AND (i."receivedDate">=a.since OR o.id IS NOT NULL)
)
INSERT INTO "PropertyReviewSnapshot" ("auditId", "receipts")
SELECT a.id, COALESCE(jsonb_agg(to_jsonb(r)-'id') FILTER (WHERE r.lpn IS NOT NULL),'[]')
FROM walks a LEFT JOIN receipts r ON a.id=r.id GROUP BY a.id;

ALTER TABLE "PropertyReviewSnapshot" ADD COLUMN "deliveries" JSONB NOT NULL DEFAULT '{}';
UPDATE "PropertyReviewSnapshot" snap SET "deliveries" = COALESCE((
 SELECT jsonb_object_agg(by_order."orderNumber", by_order.rows)
 FROM (SELECT d."orderNumber", jsonb_agg(d.observation - 'events' ORDER BY d.day) AS rows
 FROM "DmpDelivery" d INNER JOIN "PropertyAudit" a ON d."syncId"=a.sources->>'dmpId'
 WHERE a.id=snap."auditId" GROUP BY d."orderNumber") by_order), '{}');
ALTER TABLE "PropertyReviewSnapshot" ALTER COLUMN "deliveries" DROP DEFAULT;

-- Historical Pick Wave scans may predate the initial physical-count seed.
ALTER TABLE "PropertyReviewSnapshot" ADD COLUMN "priorScans" JSONB NOT NULL DEFAULT '{}';
UPDATE "PropertyReviewSnapshot" snap SET "priorScans"=COALESCE((
 SELECT jsonb_object_agg(q.lpn,to_char(q.at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 FROM (SELECT upper(trim(s."scannedValue")) AS lpn,max(s."createdAt") AS at
 FROM "PickWaveScan" s JOIN "PropertyAudit" a ON a.id=snap."auditId" AND s."createdAt"<a."startedAt"
 JOIN jsonb_array_elements(snap.receipts) r ON upper(trim(s."scannedValue"))=r->>'lpn'
 GROUP BY 1) q), '{}');
ALTER TABLE "PropertyReviewSnapshot" ALTER COLUMN "priorScans" DROP DEFAULT;

-- Only a physical Finals confirmation already present at the walk cutoff.
ALTER TABLE "PropertyReviewSnapshot" ADD COLUMN "staged" JSONB NOT NULL DEFAULT '[]';
UPDATE "PropertyReviewSnapshot" snap SET "staged"=COALESCE((
 SELECT jsonb_agg(jsonb_build_object('lpn',f.lpn,'order',f."customerOrderNumber",'day',r."dispatchDate",
   'at',to_char(f."finalizedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'lane',f.lane))
 FROM "FinalsItem" f JOIN "FinalsReport" r ON r.id=f."reportId" JOIN "PropertyAudit" a ON a.id=snap."auditId"
 WHERE f."finalizedMethod" IN ('scan','camera') AND f."finalizedAt"<=a."startedAt"
 AND f."removedInAmendment" IS NULL AND r."archivedAt" IS NULL AND r."dispatchDate">=a.sources->>'day'), '[]');
ALTER TABLE "PropertyReviewSnapshot" ALTER COLUMN "staged" DROP DEFAULT;
