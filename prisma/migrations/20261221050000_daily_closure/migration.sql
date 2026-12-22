CREATE TABLE "DailyClosure" (
    "id" SERIAL NOT NULL,
    "day" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedBy" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reopenedAt" TIMESTAMP(3),
    "reopenedBy" TEXT,
    "reopenedName" TEXT,
    CONSTRAINT "DailyClosure_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DailyClosure_day_id_idx" ON "DailyClosure"("day", "id");
CREATE UNIQUE INDEX "DailyClosure_one_closed_day" ON "DailyClosure"("day") WHERE "reopenedAt" IS NULL;
