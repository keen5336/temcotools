import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import { RelayError } from "@/lib/api-relay/model";
import { relayBody, relayReply, relayUser } from "@/lib/api-relay/http";

const id = z.string().regex(/^[a-f0-9]{64}$/);
const label = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[\p{L}\p{N} &,.'’()/-]+$/u);
const record = z
  .object({
    id,
    employeeCode: z.string().regex(/^[A-Z0-9_-]{1,24}$/),
    employeeName: z
      .string()
      .trim()
      .min(2)
      .max(150)
      .regex(/^[\p{L}\p{M} ,.'’()-]+$/u),
    warningType: label,
    category: label,
  })
  .strict();

async function handle(request: NextRequest) {
  try {
    const { user } = await relayUser(request, request.method !== "GET");
    await currentRelayAdmin(user.id);
    if (process.env.TEMCO_DEV_MODE) return relayReply({ error: "Use production for Employee Warnings." }, 403);
    if (request.method === "GET") {
      const rows = await prisma.employeeWarning.findMany({ orderBy: [{ employeeName: "asc" }, { id: "asc" }] });
      return relayReply({ rows });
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
      return relayReply({ error: "Check the employee, type and category. Use short labels only." }, 400);
    const { count } = await prisma.employeeWarning.createMany({ data: parsed.data.rows, skipDuplicates: true });
    return relayReply({ count });
  } catch (error) {
    return error instanceof RelayError
      ? relayReply({ error: error.message }, error.status)
      : relayReply({ error: "Could not process Employee Warnings." }, error instanceof SyntaxError ? 400 : 500);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
