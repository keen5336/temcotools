import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db/warehouse";
import { buildParts } from "./parts-core";

export class PartsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export async function readParts(tx: Prisma.TransactionClient, id: string, includeArchived = false) {
  const report = await tx.finalsReport.findUnique({
    where: { id },
    select: {
      id: true, dispatchDate: true, title: true, archivedAt: true, manifestRevision: true, amendmentCount: true,
      manifestSnapshot: { select: { items: { select: {
        routeCode: true, driverName: true, sku: true, description: true, qty: true,
      } } } },
      items: { where: { removedInAmendment: null }, select: { routeCode: true, lane: true } },
      partsEvents: { include: { user: { select: { displayName: true } } } },
    },
  });
  if (!report || (report.archivedAt && !includeArchived)) throw new PartsError("This Final is unavailable or archived.", 404);
  const { manifestSnapshot, items, partsEvents, ...info } = report;
  return { ...info, ...buildParts(manifestSnapshot.items, items, partsEvents) };
}
export type PartsBoard = Awaited<ReturnType<typeof readParts>>;
export function getParts(id: string) {
  return prisma.$transaction(tx => readParts(tx, id), { isolationLevel: "RepeatableRead" });
}
export const partsInput = z.object({
  id: z.string().min(1), route: z.string().min(1), code: z.string().min(1),
  amendmentCount: z.number().int().nonnegative(), version: z.number().int().nonnegative(),
  expected: z.number().int().nonnegative(), placed: z.number().int().nonnegative().nullable(),
  method: z.enum(["scanner","camera","manual","tap"]), note: z.string().trim().max(500),
});
export type PartsInput = z.infer<typeof partsInput>;

export async function recordPart(input: PartsInput, userId: string) {
  const { id, route, code, expected, placed, version, amendmentCount, method, note } = partsInput.parse(input);
  return prisma.$transaction(async tx => {
    // Serialize confirmations with each other and with archive/amend writes.
    await tx.$queryRaw`SELECT id FROM "FinalsReport" WHERE id = ${id} FOR UPDATE`;
    const board = await readParts(tx, id);
    const line = board.bins.find(b => b.route === route)?.lines.find(l => l.code === code);
    if (!line || board.amendmentCount !== amendmentCount || line.version !== version ||
        line.expected !== expected || !!line.confirmation !== (placed === null))
      throw new PartsError("This bin changed. Check the latest quantities before continuing.", 409);
    if (placed !== null && placed > expected) throw new PartsError("Quantity exceeds the route total.");
    if (placed !== null && placed < expected && !note) throw new PartsError("Explain the shortage.");
    await tx.partsEvent.create({ data: {
      id: version + 1, reportId: id, route, code, revision: board.manifestRevision, expected, placed, method, userId,
      note: placed !== null && placed < expected ? note : "",
    } });
    return readParts(tx, id);
  });
}
