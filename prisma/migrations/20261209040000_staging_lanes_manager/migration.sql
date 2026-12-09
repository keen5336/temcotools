-- CreateTable
CREATE TABLE "StagingLaneConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "fillStrategy" TEXT NOT NULL DEFAULT 'letter_first',
    "doorDirection" TEXT NOT NULL DEFAULT 'asc',
    "clearInactiveRoutes" BOOLEAN NOT NULL DEFAULT true,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StagingLaneConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StagingLaneRule" (
    "lane" TEXT NOT NULL,
    "door" INTEGER NOT NULL,
    "letter" TEXT NOT NULL,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedRoute" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StagingLaneRule_pkey" PRIMARY KEY ("lane")
);

-- CreateIndex
CREATE UNIQUE INDEX "StagingLaneRule_lockedRoute_key" ON "StagingLaneRule"("lockedRoute");

-- CreateIndex
CREATE INDEX "StagingLaneRule_door_letter_idx" ON "StagingLaneRule"("door", "letter");

-- AddForeignKey
ALTER TABLE "StagingLaneConfig" ADD CONSTRAINT "StagingLaneConfig_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed default config row
INSERT INTO "StagingLaneConfig" ("id", "fillStrategy", "doorDirection", "clearInactiveRoutes", "updatedAt")
VALUES ('default', 'letter_first', 'asc', true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
