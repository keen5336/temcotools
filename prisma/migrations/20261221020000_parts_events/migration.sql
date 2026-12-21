CREATE TABLE "PartsEvent" (
    "id" INTEGER NOT NULL,
    "reportId" TEXT NOT NULL REFERENCES "FinalsReport"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "route" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "expected" INTEGER NOT NULL,
    "placed" INTEGER,
    "note" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "userId" TEXT REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("reportId", "route", "code", "id"),
    CHECK ("expected" >= 0 AND ("placed" IS NULL OR "placed" BETWEEN 0 AND "expected")),
    CHECK ("placed" IS NULL OR "placed" = "expected" OR length(btrim("note")) > 0)
);
