import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { relayUser, relayBody, relayReply } from "@/lib/api-relay/http";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import { RelayError } from "@/lib/api-relay/model";
import {
  draftSchema,
  eventSchema,
  incidentKey,
  incidentInfo,
  safety,
  site,
  type Employee,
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
    incident: eventSchema,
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
    await currentRelayAdmin(user.id);
    if (process.env.TEMCO_DEV_MODE)
      throw new RelayError("Production only.", 403);
    const rows = await roster();
    if (req.method === "GET")
      return relayReply({
        employees: [...rows.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        cases: await prisma.disciplinaryCase.findMany({
          orderBy: { updatedAt: "desc" },
        }),
      });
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
      const c = await prisma.disciplinaryCase.findUnique({
        where: { id: data.id },
      });
      if (!c || c.state !== "Ready" || c.revision !== data.revision)
        throw new RelayError("Reopen the reviewed draft.", 409);
      const e = rows.get(c.employeeCode),
        incident = eventSchema.parse(c.incident),
        draft = draftSchema.parse(c.draft);
      const info = e && incidentInfo(e, incident);
      if (!e || e.version !== c.evidenceVersion || !draft.verified || !info)
        throw new RelayError("Evidence changed. Review the case again.", 409);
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
    const { incident, state, draft, revision } = data;
    const e = rows.get(incident.code);
    if (!e || e.version !== data.version)
      throw new RelayError("Records changed. Refresh and review again.", 409);
    if (
      state === "Ready" &&
      (!incidentInfo(e, incident) ||
        !draft.verified ||
        !draft.details ||
        !draft.action ||
        !draft.level ||
        !draft.area ||
        !draft.department ||
        (incident.source === "Attendance") !== (draft.area === "ATTENDANCE"))
    )
      throw new RelayError(
        "Check the incident, department, area, level, details, action and verification.",
      );
    const item = {
      employeeCode: e.code,
      source: incident.source,
      incident,
      state,
      draft,
      evidenceVersion: e.version,
      updatedBy: user.id,
    };
    const result =
      revision === 0
        ? await prisma.disciplinaryCase.createMany({
            data: [{ id: id(incident), ...item }],
            skipDuplicates: true,
          })
        : await prisma.disciplinaryCase.updateMany({
            where: { id: id(incident), revision },
            data: { ...item, revision: { increment: 1 } },
          });
    if (!result.count)
      throw new RelayError(
        "Another reviewer saved this incident. Reload to see their changes.",
        409,
      );
    return relayReply({ ok: true });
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
