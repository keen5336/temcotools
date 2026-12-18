CREATE TABLE "SthSync" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "dispatch" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "active" TEXT,
    "claimedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "state" JSONB NOT NULL,
    "phase" TEXT NOT NULL,
    CONSTRAINT "SthSync_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SthSync_active_key" ON "SthSync"("active");
CREATE INDEX "SthSync_startedAt_idx" ON "SthSync"("startedAt");
