CREATE TABLE "DispatchStaging" (
    "dispatchDate" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "manifestId" TEXT NOT NULL,
    "assignments" JSONB NOT NULL,
    "savedBy" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DispatchStaging_pkey" PRIMARY KEY ("dispatchDate", "revision")
);
