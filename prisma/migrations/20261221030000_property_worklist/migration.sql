-- Outstanding follow-ups for units without fresh evidence at the next count.
ALTER TABLE "PropertyReviewSnapshot" ADD COLUMN "workCarry" JSONB;
ALTER TABLE "PropertyReviewEvent" ADD COLUMN "priority" TEXT, ADD COLUMN "dueDay" TEXT, ADD COLUMN "handoff" JSONB;
