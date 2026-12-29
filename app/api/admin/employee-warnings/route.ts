import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { canImportPaycom } from "@/lib/job-role";
import { RelayError } from "@/lib/api-relay/model";
import { relayBody, relayReply, relayUser } from "@/lib/api-relay/http";

const id = z.string().regex(/^[a-f0-9]{64}$/);
const label = z
  .string()
  .trim()
  .min(2)
  .max(240)
  .regex(/^[\p{L}\p{N} &,.‘'’()/+_#%–—-]+$/u);
const record = z
  .object({
    id,
    revision: id,
    previousRevision: id.nullable(),
    employeeCode: z.string().regex(/^[A-Z0-9_-]{1,24}$/),
    employeeName: z
      .string()
      .trim()
      .min(2)
      .max(150)
      .regex(/^[\p{L}\p{M} ,.'’()-]+$/u),
    disciplineType: label.toUpperCase(),
    area: label.toUpperCase(),
    department: label.nullable().default(null),
    formDate: z.iso.date().nullable().default(null),
    instanceDate: z.iso.date().nullable().default(null),
  })
  .strict();

async function handle(request: NextRequest) {
  try {
    const { user } = await relayUser(request, request.method !== "GET");
    if (!canImportPaycom(user) || (request.method === "DELETE" && user.role !== "admin"))
      throw new RelayError("Paycom access denied.", 403);
    if (process.env.TEMCO_DEV_MODE) return relayReply({ error: "Use production for Employee Warnings." }, 403);
    if (request.method === "GET") {
      const rows = await prisma.employeeWarning.findMany({ orderBy: [{ employeeName: "asc" }, { id: "asc" }] });
      const points = await prisma.paycomPointHistory.findMany({orderBy:{employeeName:"asc"}});
      return relayReply({ rows, points });
    }
    const body = await relayBody(request);
    if (request.method === "DELETE") {
      const parsed = z.object({ id }).strict().safeParse(body);
      if (!parsed.success) return relayReply({ error: "Invalid warning key." }, 400);
      await prisma.employeeWarning.deleteMany({ where: parsed.data });
      return relayReply({ ok: true });
    }
    const parsed = z
      .object({ rows: z.array(record).min(1).max(100) })
      .strict()
      .safeParse(body);
    if (!parsed.success)
      return relayReply({ error: "Check the employee, discipline type, area, department and dates." }, 400);
    // Never let a second reviewer overwrite an intervening save or restore a deleted warning.
    const count = await prisma.$transaction(async (tx) => {
      let changed = 0;
      for (const { previousRevision, ...row } of parsed.data.rows) {
        const result =
          previousRevision === null
            ? await tx.employeeWarning.createMany({ data: [row], skipDuplicates: true })
            : await tx.employeeWarning.updateMany({
                where: { id: row.id, employeeCode: row.employeeCode, revision: previousRevision },
                data: row,
              });
        if (result.count === 0) {
          const current = await tx.employeeWarning.findUnique({ where: { id: row.id } });
          if (
            current?.revision !== row.revision ||
            current.employeeCode !== row.employeeCode ||
            current.employeeName !== row.employeeName ||
            current.disciplineType !== row.disciplineType ||
            current.area !== row.area ||
            current.department !== row.department ||
            current.formDate !== row.formDate ||
            current.instanceDate !== row.instanceDate
          )
            throw new RelayError("The saved warning changed. Refresh and scan again.", 409);
        }
        changed += result.count;
      }
      return changed;
    });
    return relayReply({ count });
  } catch (error) {
    return error instanceof RelayError
      ? relayReply({ error: error.message }, error.status)
      : relayReply({ error: "Could not process Employee Warnings." }, error instanceof SyntaxError ? 400 : 500);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
