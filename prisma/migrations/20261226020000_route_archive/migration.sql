CREATE TABLE "RouteArchiveRun" (
    "id" TEXT PRIMARY KEY, "fromDay" TEXT NOT NULL, "toDay" TEXT NOT NULL,
    "mode" TEXT NOT NULL, "total" INTEGER NOT NULL, "saved" INTEGER NOT NULL DEFAULT 0,
    "pending" TEXT[] DEFAULT ARRAY[]::TEXT[], "changed" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT NOT NULL, "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL, "finishedAt" TIMESTAMP(3)
);
CREATE INDEX "RouteArchiveRun_startedAt_idx" ON "RouteArchiveRun"("startedAt");
CREATE TABLE "RouteArchive" (
    "routeId" TEXT NOT NULL, "revision" INTEGER NOT NULL, "day" TEXT NOT NULL,
    "driverId" TEXT, "current" BOOLEAN NOT NULL DEFAULT true,
    "summary" JSONB NOT NULL, "metrics" JSONB, "runId" TEXT NOT NULL, "checkedRunId" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("routeId", "revision")
);
CREATE UNIQUE INDEX "RouteArchive_one_current" ON "RouteArchive"("routeId") WHERE "current";
CREATE INDEX "RouteArchive_current_day_idx" ON "RouteArchive"("current", "day");
CREATE INDEX "RouteArchive_driverId_current_idx" ON "RouteArchive"("driverId", "current");
CREATE TABLE "RouteArchiveDriver" (
    "driverId" TEXT PRIMARY KEY, "rowId" TEXT NOT NULL, "userId" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL
);
