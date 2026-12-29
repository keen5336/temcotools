ALTER TYPE "JobRole" ADD VALUE 'driver_manager';

-- Null means evidence available for selection. Preserve every previously edited form.
ALTER TABLE "DisciplinaryCase" ADD COLUMN "caseId" TEXT;
UPDATE "DisciplinaryCase" SET "caseId" = "id"
WHERE "state" <> 'Draft' OR "draft" <> '{}'::jsonb;
CREATE INDEX "DisciplinaryCase_caseId_idx" ON "DisciplinaryCase" ("caseId");
