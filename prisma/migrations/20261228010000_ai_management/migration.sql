CREATE TABLE "AiRevision" (
 "id" TEXT PRIMARY KEY, "site" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "actor" TEXT NOT NULL, "settings" JSONB NOT NULL
);
CREATE INDEX "AiRevision_site_createdAt_idx" ON "AiRevision" ("site", "createdAt");
CREATE TABLE "AiRun" (
 "id" TEXT PRIMARY KEY, "site" TEXT NOT NULL, "feature" TEXT NOT NULL, "revision" TEXT NOT NULL,
 "actorId" TEXT NOT NULL, "actor" TEXT NOT NULL, "model" TEXT NOT NULL, "effort" TEXT NOT NULL,
 "provider" TEXT NOT NULL, "auditId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "finishedAt" TIMESTAMP(3), "status" TEXT NOT NULL, "tokens" INTEGER NOT NULL DEFAULT 0,
 "cost" DOUBLE PRECISION NOT NULL DEFAULT 0, "reserved" DOUBLE PRECISION NOT NULL,
 "items" INTEGER NOT NULL, "result" JSONB
);
CREATE INDEX "AiRun_site_createdAt_idx" ON "AiRun" ("site", "createdAt");
CREATE INDEX "AiRun_site_auditId_createdAt_idx" ON "AiRun" ("site", "auditId", "createdAt");
