import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { canImportPaycom } from "@/lib/job-role";
import { RelayError } from "@/lib/api-relay/model";
import { relayReply, relayUser } from "@/lib/api-relay/http";
import { mergePoints, type PointEvent, type PointReport } from "@/lib/employee-points";

const amount = z.int().min(-100000000).max(100000000).nullable();
const event = z
  .strictObject({
    key: z.string().regex(/^[a-f0-9]{64}$/),
    date: z.iso.date(),
    kind: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[\p{L}\p{N} &,.‘'’()/+_#%–—-]+$/u),
    expires: z.iso.date().nullable(),
    overridden: z.boolean(),
    value: amount,
  })
  .refine((e) => e.overridden || e.value !== null);
const employee = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .regex(/^[\p{L}\p{M} ,.'’()-]+$/u),
  code: z.string().regex(/^[A-Z0-9_-]{1,24}$/),
  total: amount,
  events: z.array(event).max(2000),
});
const report = z.strictObject({
  start: z.iso.date(),
  end: z.iso.date(),
  observedAt: z.iso.datetime(),
  rows: z.array(employee).min(1).max(3000),
});

function validate(data: PointReport) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" });
  const end = today.format(new Date());
  const start = new Date(end);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  if (start.getUTCMonth() === new Date(end).getUTCMonth()) start.setUTCDate(start.getUTCDate() + 1);
  const when = Date.parse(data.observedAt);
  if (
    data.end !== end ||
    data.start !== start.toISOString().slice(0, 10) ||
    today.format(when) !== end ||
    when > Date.now() + 60000
  )
    throw new RelayError("Run a fresh past-year report through today.", 409);
  const employees = new Set(),
    keys = new Set();
  for (const row of data.rows) {
    if (
      employees.has(row.code) ||
      (row.total === null
        ? row.events.length > 0
        : row.events.reduce((sum, e) => sum + (e.value ?? 0), 0) !== row.total)
    )
      throw new RelayError("Check the employee selection and Paycom totals.");
    employees.add(row.code);
    for (const e of row.events) {
      if (keys.has(e.key) || e.date < data.start || e.date > data.end)
        throw new RelayError("Check the Paycom exception dates and identifiers.");
      keys.add(e.key);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    const { user } = await relayUser(request, true);
    if (!canImportPaycom(user))
      throw new RelayError("Paycom access denied.", 403);
    if (process.env.TEMCO_DEV_MODE) throw new RelayError("Points history is production only.", 403);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 2000000) throw new RelayError("Points report too large.", 413);
    const parsed = report.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new RelayError("Check the report format and employee fields.");
    const data = parsed.data;
    validate(data);
    const observedAt = new Date(data.observedAt);
    await prisma.$transaction(
      async (tx) => {
        // Serialize simultaneous reviews, including first imports without existing rows.
        await tx.$executeRaw`LOCK TABLE "PaycomPointHistory" IN SHARE ROW EXCLUSIVE MODE`;
        const existing = new Map((await tx.paycomPointHistory.findMany()).map((row) => [row.employeeCode, row]));
        for (const row of data.rows) {
          const old = existing.get(row.code);
          if (old && old.observedAt > observedAt)
            throw new RelayError("Newer points have been saved. Run the report again.", 409);
          if (old && +old.observedAt === +observedAt) continue;
          const events = mergePoints(
            (old?.events ?? []) as unknown as PointEvent[],
            row.events,
            data.start,
            data.end,
            data.observedAt,
          );
          const item = {
            employeeCode: row.code,
            employeeName: row.name,
            total: row.total,
            startDate: data.start,
            throughDate: data.end,
            observedAt,
            events,
          };
          await tx.paycomPointHistory.upsert({ where: { employeeCode: row.code }, create: item, update: item });
        }
      },
      { timeout: 20000 },
    );
    return relayReply({ count: data.rows.length });
  } catch (error) {
    if (error instanceof RelayError) return relayReply({ error: error.message }, error.status);
    return relayReply(
      { error: "Could not save points. Check the lookup before retrying." },
      error instanceof SyntaxError ? 400 : 500,
    );
  }
}
