CREATE TABLE "PaycomPointHistory" (
    "employeeCode" TEXT PRIMARY KEY,
    "employeeName" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "throughDate" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "total" INTEGER,
    "events" JSONB NOT NULL
);
