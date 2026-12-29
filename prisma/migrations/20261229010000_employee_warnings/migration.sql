CREATE TABLE "EmployeeWarning" (
    "id" TEXT PRIMARY KEY,
    "employeeCode" TEXT NOT NULL,
    "employeeName" TEXT NOT NULL,
    "warningType" TEXT NOT NULL,
    "category" TEXT NOT NULL
);
CREATE INDEX "EmployeeWarning_employeeCode_idx" ON "EmployeeWarning" ("employeeCode");
