CREATE TABLE "ShipToHomeReview" (
  "id" TEXT PRIMARY KEY,
  "identity" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "reviewDay" TEXT,
  "actorId" TEXT NOT NULL,
  "actorName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ShipToHomeReview_identity_createdAt_idx" ON "ShipToHomeReview"("identity","createdAt");
