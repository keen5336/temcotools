CREATE TABLE "DisciplinaryCase" (
  "id" TEXT PRIMARY KEY,
  "employeeCode" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "incident" JSONB NOT NULL,
  "state" TEXT NOT NULL,
  "draft" JSONB NOT NULL,
  "evidenceVersion" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedBy" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "DisciplinaryCase_employeeCode_idx" ON "DisciplinaryCase" ("employeeCode");
