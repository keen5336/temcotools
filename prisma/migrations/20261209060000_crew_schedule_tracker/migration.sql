-- CreateTable
CREATE TABLE "CrewScheduleCode" (
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "textColor" TEXT NOT NULL DEFAULT '#FFFFFF',
    "countsAsWorked" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrewScheduleCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "CrewScheduleRow" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'employee',
    "name" TEXT NOT NULL,
    "accentColor" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrewScheduleRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrewScheduleEntry" (
    "id" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "workDate" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "note" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrewScheduleEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrewScheduleCode_isArchived_sortOrder_idx" ON "CrewScheduleCode"("isArchived", "sortOrder");

-- CreateIndex
CREATE INDEX "CrewScheduleRow_isArchived_sortOrder_idx" ON "CrewScheduleRow"("isArchived", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "CrewScheduleEntry_rowId_workDate_key" ON "CrewScheduleEntry"("rowId", "workDate");

-- CreateIndex
CREATE INDEX "CrewScheduleEntry_workDate_idx" ON "CrewScheduleEntry"("workDate");

-- CreateIndex
CREATE INDEX "CrewScheduleEntry_rowId_workDate_idx" ON "CrewScheduleEntry"("rowId", "workDate");

-- AddForeignKey
ALTER TABLE "CrewScheduleEntry" ADD CONSTRAINT "CrewScheduleEntry_rowId_fkey" FOREIGN KEY ("rowId") REFERENCES "CrewScheduleRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed default crew schedule codes
INSERT INTO "CrewScheduleCode" ("code", "label", "color", "textColor", "countsAsWorked", "sortOrder", "isArchived", "updatedAt")
VALUES
    ('W',   'Worked',     '#55B37C', '#FFFFFF', true,  10,  false, CURRENT_TIMESTAMP),
    ('D',   'Distance',   '#F59B85', '#1E293B', true,  20,  false, CURRENT_TIMESTAMP),
    ('P',   'PLBR',       '#B38BED', '#FFFFFF', true,  30,  false, CURRENT_TIMESTAMP),
    ('TRN', 'Training',   '#F59E0B', '#1E293B', true,  40,  false, CURRENT_TIMESTAMP),
    ('HS',  'Hotshot',    '#EF4444', '#FFFFFF', true,  50,  false, CURRENT_TIMESTAMP),
    ('TRV', 'Travel',     '#7C3AED', '#FFFFFF', true,  60,  false, CURRENT_TIMESTAMP),
    ('SB',  'Standby',    '#3B82F6', '#FFFFFF', false, 70,  false, CURRENT_TIMESTAMP),
    ('CI',  'Called In',  '#94A3B8', '#FFFFFF', false, 80,  false, CURRENT_TIMESTAMP),
    ('NC',  'No Call',    '#991B1B', '#FFFFFF', false, 90,  false, CURRENT_TIMESTAMP),
    ('INJ', 'Injured',    '#C2410C', '#FFFFFF', false, 100, false, CURRENT_TIMESTAMP),
    ('OFF', 'Off',        '#CBD5E1', '#334155', false, 110, false, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
