-- Unzoned doors stay shared. The existing floor keeps every block and route lock.
ALTER TABLE "StagingLaneConfig"
    ADD COLUMN "doorZones" JSONB NOT NULL DEFAULT '{}',
    ALTER COLUMN "doorDirection" SET DEFAULT 'desc';

UPDATE "StagingLaneConfig" SET "doorDirection" = 'desc', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'default' AND "doorDirection" = 'asc';
