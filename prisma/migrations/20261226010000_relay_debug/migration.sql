CREATE TABLE "RelayRecording" (
    "id" TEXT PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "origin" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "events" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "RelayRecording_ownerId_createdAt_idx" ON "RelayRecording" ("ownerId","createdAt");
