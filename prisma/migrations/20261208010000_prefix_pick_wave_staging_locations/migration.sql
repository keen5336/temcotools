-- Prefix bay staging locations (e.g. 12-C -> STG-12-C) so they match WMS LoadLocation values.
INSERT INTO "PickWaveStagingLocation" ("name", "createdAt")
SELECT 'STG-' || "name", "createdAt"
FROM "PickWaveStagingLocation"
WHERE "name" ~ '^[0-9]+-[A-Z]+$'
ON CONFLICT ("name") DO NOTHING;

DELETE FROM "PickWaveStagingLocation"
WHERE "name" ~ '^[0-9]+-[A-Z]+$';
