-- One-time bootstrap. Pass wave, from_utc, through_utc and the reviewed digest, scans and units via psql -v.
-- Times are inclusive UTC timestamps as stored by Prisma. Never copy demo scans or create a synthetic LPN.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
LOCK TABLE "PropertyAudit" IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE seed_input ON COMMIT DROP AS
  SELECT :'wave'::text wave, :'from_utc'::timestamp lo, :'through_utc'::timestamp hi,
         :'digest'::text fingerprint, :scans::int scans, :units::int units;
CREATE TEMP TABLE seed_scans ON COMMIT DROP AS
  SELECT s.*, i.lpn, i."orderNumber", i.sku, i."serialNumber", i."trackingNumber", i.status,
         CASE WHEN NOT i."asnOnly" AND NOT i."reportPending" THEN nullif(i."receivedDate",'') END AS receipt,
         p."routeNumber", m."stagingLocation"
  FROM "PickWaveScan" s JOIN seed_input b ON s."pickWaveId"=b.wave AND s."createdAt" BETWEEN b.lo AND b.hi
  LEFT JOIN "WmsInventoryItem" i ON i.lpn=upper(trim(s."scannedValue"))
  LEFT JOIN "PickWaveItem" p ON p.id=s."itemId" AND p."pickWaveId"=b.wave AND p.lpn=i.lpn
  LEFT JOIN "PickWaveRouteMapping" m ON m."pickWaveId"=b.wave AND m."routeNumber"=p."routeNumber";
DO $$
DECLARE
  b seed_input%ROWTYPE;
  run_id text := gen_random_uuid()::text;
BEGIN
  SELECT * INTO STRICT b FROM seed_input;
  IF b.scans < 1 OR b.units < 1 OR (SELECT count(*) FROM seed_scans) <> b.scans
    OR (SELECT count(DISTINCT lpn) FROM seed_scans) <> b.units
    OR (SELECT md5(string_agg(id||"scannedValue"||"createdAt"::text,',' ORDER BY id)) FROM seed_scans)
        IS DISTINCT FROM b.fingerprint THEN RAISE EXCEPTION 'Reviewed scans or LPN coverage changed'; END IF;
  IF EXISTS(SELECT 1 FROM "PropertyAudit" WHERE "sourceWaveId"=b.wave AND sources->>'digest'=b.fingerprint)
    THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM "PropertyAudit") OR EXISTS(SELECT 1 FROM "PropertyUnit")
    THEN RAISE EXCEPTION 'Cannot initialize over existing inventory'; END IF;
  INSERT INTO "PropertyAudit" (id, mode, "dispatchDate", "sourceWaveId", sources, "startedAt", "startedBy", "finishedAt", notes)
  SELECT run_id, 'baseline', w."dispatchDate", w.id,
         jsonb_build_object('manifestId',w."manifestSnapshotId",'inventoryId',w."inventorySyncId",
                            'digest',b.fingerprint,'matched',(SELECT count(*) FROM seed_scans WHERE matched)),
         (SELECT min("createdAt") FROM seed_scans), 'pick-wave-import', (SELECT max("createdAt") FROM seed_scans),
         'Imported Pick Wave observations. No prior physical count to compare.'
  FROM "PickWave" w WHERE w.id=b.wave;
  INSERT INTO "PropertyUnit" (id,lpn,"orderNumber",sku,"receivedDate","serialNumber","trackingNumber","firstSeenAt","lastSeenAt","lastAuditId")
  SELECT gen_random_uuid()::text, lpn,"orderNumber",sku,receipt,"serialNumber","trackingNumber",min("createdAt"),max("createdAt"),run_id
    FROM seed_scans WHERE lpn IS NOT NULL GROUP BY lpn,"orderNumber",sku,receipt,"serialNumber","trackingNumber";
  INSERT INTO "PropertyAuditLine" ("auditId",lpn,"unitId",expected,"orderNumber",sku,"receivedDate","serialNumber","trackingNumber","wmsStatus",route,lane)
  SELECT DISTINCT ON (s.lpn) run_id,s.lpn,u.id,false,s."orderNumber",s.sku,s.receipt,s."serialNumber",s."trackingNumber",
    trim(s.status),coalesce(s."routeNumber",''),coalesce(s."stagingLocation",'')
    FROM seed_scans s JOIN "PropertyUnit" u ON u.lpn=s.lpn ORDER BY s.lpn,s.matched DESC,s."createdAt",s.id;
  INSERT INTO "PropertyObservation" (id,"auditId","unitId",lpn,value,source,"sourceScanId","operatorId","observedAt")
  SELECT gen_random_uuid()::text,run_id,u.id,s.lpn,s."scannedValue",'pick-wave',s.id,coalesce(s."scannedByUserId",'unknown'),s."createdAt"
    FROM seed_scans s LEFT JOIN "PropertyUnit" u ON u.lpn=s.lpn;
END $$;
SELECT count(*) AS observations,count(DISTINCT o.lpn) AS identified,
       count(*) FILTER (WHERE o.lpn IS NULL) AS unresolved, count(DISTINCT u."orderNumber") AS orders
  FROM "PropertyObservation" o JOIN "PropertyAudit" a ON o."auditId"=a.id
  LEFT JOIN "PropertyUnit" u ON u.id=o."unitId" WHERE a."sourceWaveId"=:'wave';
COMMIT;
