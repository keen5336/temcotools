import { createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { relayUser, relayBody, relayReply } from "@/lib/api-relay/http";
import { canReviewCases } from "@/lib/job-role";
import { RelayError } from "@/lib/api-relay/model";
import {
  draftSchema,
  eventSchema,
  incidentKey,
  incidentInfo,
  safety,
  site,
  type Employee,
  byNewest,
  type Review,
  type Incident,
} from "@/lib/disciplinary";
import type { PointHistory } from "@/lib/employee-points";
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const id = (i: Incident) => hash(incidentKey(i));
const version = z.string().regex(/^[a-f0-9]{64}$/);
const requestBody = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("import"),
    rows: z.array(safety).min(1).max(1000),
  }),
  z.strictObject({
    op: z.literal("save"),
    incidents: z.array(eventSchema).min(1).max(1000),
    caseId: version.optional(),
    draft: draftSchema,
    state: z.enum(["Draft", "Ready", "Handled", "Dismissed"]),
    version,
    revision: z.int().nonnegative(),
  }),
  z.strictObject({
    op: z.literal("fill"),
    id: version,
    revision: z.int().positive(),
  }),
]);
async function roster() {
  const rows = new Map<string, Employee>();
  const [points, warnings] = await prisma.$transaction([
    prisma.paycomPointHistory.findMany(),
    prisma.employeeWarning.findMany({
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
  for (const e of rows.values()) e.version = hash(JSON.stringify(e));
  return rows;
}
async function handle(req: NextRequest) {
  try {
    const { user } = await relayUser(req, req.method !== "GET");
    const actor = await prisma.user.findUnique({
      where: { id: user.id },
      select: { isActive: true, role: true, jobRole: true },
    });
    if (!actor || !canReviewCases(actor))
      throw new RelayError("Case review access required.", 403);
    if (process.env.TEMCO_DEV_MODE)
      throw new RelayError("Production only.", 403);
    const rows = await roster();
    if (req.method === "GET") {
      const cases = new Map<string, Review>(),
        alerts: Incident[] = [];
      for (const c of await prisma.disciplinaryCase.findMany({
        orderBy: { updatedAt: "desc" },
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
      return relayReply({
        employees: [...rows.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        cases: [...cases.values()],
        alerts,
      });
    }
    const data = requestBody.parse(await relayBody(req));
    if (data.op === "import") {
      const items = data.rows.map((incident) => {
        const e = rows.get(incident.code);
        if (!e) throw new RelayError("Match each alert to an employee.");
        return {
          id: id(incident),
          employeeCode: e.code,
          incident,
          source: incident.source,
          state: "Draft",
          draft: {},
          evidenceVersion: e.version,
          updatedBy: user.id,
        };
      });
      const result = await prisma.disciplinaryCase.createMany({
        data: items,
        skipDuplicates: true,
      });
      return relayReply({ count: result.count });
    }
    if (data.op === "fill") {
      const members = await prisma.disciplinaryCase.findMany({
        where: { caseId: data.id },
      });
      const c = members[0];
      if (
        !c ||
        members.some((r) => r.state !== "Ready" || r.revision !== data.revision)
      )
        throw new RelayError("Reopen the reviewed draft.", 409);
      const e = rows.get(c.employeeCode),
        draft = draftSchema.parse(c.draft);
      const incidents = members.map((m) => eventSchema.parse(m.incident));
      if (
        !e ||
        e.version !== c.evidenceVersion ||
        !draft.verified ||
        incidents.some((i) => i.code !== e.code || !incidentInfo(e, i))
      )
        throw new RelayError("Evidence changed. Review the case again.", 409);
      const info = incidentInfo(e, byNewest(e, incidents)[0])!;
      return relayReply({
        code: e.code,
        site,
        level: draft.level,
        department: draft.department,
        area: draft.area,
        date: info.date,
        details: draft.details,
        action: draft.action,
      });
    }
    const { incidents, state, draft, revision } = data;
    const { code, source } = incidents[0],
      e = rows.get(code);
    const ids = incidents.map(id);
    if (
      incidents.some((i) => i.code !== code || i.source !== source) ||
      new Set(ids).size !== ids.length
    )
      throw new RelayError(
        "Select distinct incidents for one employee and area.",
      );
    if (!e || e.version !== data.version)
      throw new RelayError("Records changed. Refresh and review again.", 409);
    if (
      state === "Ready" &&
      (!draft.verified ||
        !draft.details ||
        !draft.action ||
        !draft.level ||
        !draft.area ||
        !draft.department ||
        (source === "Attendance") !== (draft.area === "ATTENDANCE") ||
        incidents.some((i) => !incidentInfo(e, i)))
    )
      throw new RelayError("Check all incidents and verify the form fields.");
    const caseId = data.caseId ?? randomBytes(32).toString("hex");
    const conflict = () =>
      new RelayError(
        "Case changed or already assigned. Refresh before continuing.",
        409,
      );
    await prisma.$transaction(async (tx) => {
      // Serialize membership changes, including first saves without existing incident rows.
      await tx.$executeRaw`LOCK TABLE "DisciplinaryCase" IN SHARE ROW EXCLUSIVE MODE`;
      const found = await tx.disciplinaryCase.findMany({
        where: { OR: [{ employeeCode: code, source }, { caseId }] },
      });
      const current = found.filter((c) => c.caseId === caseId);
      if (
        !!data.caseId !== !!current.length ||
        (!current.length && revision !== 0) ||
        current.some(
          (c) =>
            c.employeeCode !== code ||
            c.source !== source ||
            c.revision !== revision,
        )
      )
        throw conflict();
      if (
        (state === "Draft" || state === "Ready") &&
        found.some(
          (c) =>
            c.caseId &&
            c.caseId !== caseId &&
            ["Draft", "Ready"].includes(c.state),
        )
      )
        throw new RelayError(
          "Finish the existing case for this area first.",
          409,
        );
      const item = {
        employeeCode: code,
        source,
        caseId,
        state,
        draft,
        evidenceVersion: e.version,
        updatedBy: user.id,
        revision: revision + 1,
      };
      const known = new Map(found.map((c) => [c.id, c]));
      const create = incidents.flatMap((incident, n) => {
        const existing = known.get(ids[n]);
        if (existing?.caseId && existing.caseId !== caseId) throw conflict();
        if (source === "Safety" && !existing)
          throw new RelayError("Import the alert first.");
        if (
          existing &&
          incident.source === "Safety" &&
          JSON.stringify(safety.parse(existing.incident)) !==
            JSON.stringify(incident)
        )
          throw conflict();
        if (!existing && !incidentInfo(e, incident))
          throw new RelayError("Select an eligible incident.");
        return existing ? [] : [{ ...item, id: ids[n], incident }];
      });
      await tx.disciplinaryCase.updateMany({
        where: { caseId, id: { notIn: ids } },
        data: {
          caseId: null,
          state: "Draft",
          draft: {},
          updatedBy: user.id,
          revision: { increment: 1 },
        },
      });
      await tx.disciplinaryCase.updateMany({
        where: { id: { in: ids } },
        data: item,
      });
      if (create.length) await tx.disciplinaryCase.createMany({ data: create });
    });
    return relayReply({ ok: true, caseId });
  } catch (err) {
    if (err instanceof RelayError)
      return relayReply({ error: err.message }, err.status);
    return relayReply(
      { error: "Unable to process case. Check the fields and reload." },
      err instanceof z.ZodError ? 400 : 500,
    );
  }
}
export { handle as GET, handle as POST };
