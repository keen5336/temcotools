import { Prisma } from "@prisma/client";
import { z } from "zod";
import { RelayError } from "./api-relay/model";
import { AuthError } from "./auth/policy";
import { prisma } from "./db/warehouse";
import { parseLookup } from "./dmp-core";
import { readCycle } from "./daily-cycle";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { finishCount } from "./property-audit";

const day = z.string().refine((value) => parseLookup("date", value)?.query === value);
const note = z
  .string()
  .trim()
  .max(1000)
  .refine((s) => !s.includes("\0"))
  .default("");
export const closeRequest = z
  .object({
    day,
    revision: z.number().int().nonnegative(),
    confirmedEarly: z.boolean(),
    historical: z.literal(true).optional(),
    reason: note,
    openCount: z
      .object({
        id: z.string().uuid(),
        count: z.number().int().nonnegative(),
        finish: z.boolean(),
        explanation: note,
      })
      .strict()
      .optional(),
  })
  .strict();
export const reopenRequest = z
  .object({
    day,
    revision: z.number().int().positive(),
    reopen: z.literal(true),
  })
  .strict();

function assertToday(value: string, now = new Date()) {
  if (value !== warehouseCalendarDay(now))
    throw new AuthError("The warehouse day changed. Refresh Daily Progress.", 409);
}
function changed() {
  return new AuthError("The day changed in another tab. Refresh to see the latest progress.", 409);
}
async function administrator(tx: Prisma.TransactionClient, actor: string) {
  const user = await tx.user.findUnique({
    where: { id: actor },
    select: { isActive: true, role: true, displayName: true },
  });
  if (!user?.isActive || user.role !== "admin") throw new AuthError("Administrator access required.", 403);
  return user.displayName;
}

export async function reopenDay(input: z.infer<typeof reopenRequest>, actor: string) {
  return prisma.$transaction(async (tx) => {
    const reopenedName = await administrator(tx, actor);
    assertToday(input.day);
    const result = await tx.dailyClosure.updateMany({
      where: { id: input.revision, day: input.day, reopenedAt: null },
      data: { reopenedAt: new Date(), reopenedBy: actor, reopenedName },
    });
    if (!result.count) throw changed();
    assertToday(input.day);
    return { reopened: true };
  });
}

export async function finishDay(input: z.infer<typeof closeRequest>, actor: string) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const today = warehouseCalendarDay();
        const historical = input.historical === true;
        if (!parseLookup("date", input.day) || (historical ? input.day >= today : input.day !== today))
          throw new AuthError("The warehouse day changed. Refresh Daily Progress.", 409);
        const history = historical ? {} : undefined;
        // Wait for any in-flight scanner FOR UPDATE lock before the repeatable
        // snapshot starts, so a scan that just arrived cannot be missed.
        if (input.openCount?.finish) await tx.$executeRaw`LOCK TABLE "PropertyAudit" IN EXCLUSIVE MODE`;
        const name = await administrator(tx, actor);
        let cycle = await readCycle(tx, input.day, history);
        if (cycle.closure) return cycle;
        if (cycle.revision !== input.revision) throw changed();
        if (cycle.done < cycle.total && !input.confirmedEarly)
          throw new AuthError("Review the unfinished steps and confirm closing early.", 409);
        const count = input.openCount;
        if (cycle.openCount?.id !== count?.id || cycle.openCount?.count !== count?.count)
          throw new AuthError(
            "The open count changed. Refresh and review the latest scans before closing.",
            409,
          );
        if (count?.finish) {
          await finishCount(tx, count.id, actor, count.count, count.explanation);
          cycle = await readCycle(tx, input.day, history);
        }
        const closedAt = new Date();
        assertToday(today, closedAt);
        const row = await tx.dailyClosure.create({
          data: {
            day: input.day,
            closedAt,
            closedBy: actor,
            name,
            reason: input.reason,
            snapshot: JSON.parse(JSON.stringify(cycle)) as Prisma.InputJsonValue,
          },
        });
        return {
          ...cycle,
          revision: row.id,
          closure: { by: name, at: closedAt.toISOString(), reason: row.reason },
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 20000 },
    );
  } catch (error) {
    if (error instanceof RelayError) throw new AuthError(error.message, error.status);
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
      throw changed();
    throw error;
  }
}
