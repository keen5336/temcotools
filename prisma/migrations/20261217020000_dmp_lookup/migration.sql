CREATE TABLE "DmpLookup" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "evidence" JSONB NOT NULL,
    CONSTRAINT "DmpLookup_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DmpLookup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DmpLookup_userId_checkedAt_idx" ON "DmpLookup"("userId", "checkedAt");
CREATE INDEX "DmpLookup_userId_kind_query_checkedAt_idx" ON "DmpLookup"("userId", "kind", "query", "checkedAt");
