import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import {
  draftSchema,
  eventSchema,
  type Employee,
  type Incident,
  type Review,
} from "./disciplinary";
import type { PointHistory } from "./employee-points";

export async function roster(employeeCode?: string) {
  const where = employeeCode === undefined ? {} : { employeeCode };
  const rows = new Map<string, Employee>();
  const [points, warnings] = await prisma.$transaction([
    prisma.paycomPointHistory.findMany({ where }),
    prisma.employeeWarning.findMany({
      where,
      orderBy: [{ formDate: { sort: "desc", nulls: "last" } }, { id: "asc" }],
    }),
  ]);
  for (const p of points)
    rows.set(p.employeeCode, {
      code: p.employeeCode,
      name: p.employeeName,
      points: p as unknown as PointHistory,
      warnings: [],
      version: "",
    });
  for (const w of warnings) {
    const e: Employee = rows.get(w.employeeCode) ?? {
      code: w.employeeCode,
      name: w.employeeName,
      points: null,
      warnings: [],
      version: "",
    };
    const { formDate, instanceDate, disciplineType, department, area } = w;
    e.warnings.push({
      formDate,
      instanceDate,
      disciplineType,
      department,
      area,
    });
    rows.set(e.code, e);
  }
  for (const e of rows.values()) {
    e.version = createHash("sha256").update(JSON.stringify(e)).digest("hex");
    // A Paycom refresh doesn't alter the facts of a standalone write-up.
    e.manualVersion = createHash("sha256")
      .update(JSON.stringify([e.code, e.name]))
      .digest("hex");
  }
  return rows;
}

// Each saved form has one row per incident. Group before counting or paginating.
export async function savedReviews(
  where: Prisma.DisciplinaryCaseWhereInput = {},
) {
  const cases = new Map<string, Review>(),
    alerts: Incident[] = [];
  for (const c of await prisma.disciplinaryCase.findMany({
    where,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  })) {
    const i = eventSchema.parse(c.incident);
    if (!c.caseId) {
      if (i.source === "Safety") alerts.push(i);
      continue;
    }
    const existing = cases.get(c.caseId);
    if (existing) {
      existing.incidents.push(i);
      continue;
    }
    cases.set(c.caseId, {
      id: c.caseId,
      incidents: [i],
      state: c.state as Review["state"],
      draft: draftSchema.parse(c.draft),
      revision: c.revision,
      updatedAt: c.updatedAt.toISOString(),
      updatedBy: c.updatedBy,
      evidenceVersion: c.evidenceVersion,
    });
  }
  return { cases: [...cases.values()], alerts };
}
