import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { prisma } from "@/lib/db/warehouse";
import { getWarehouseTodayIso } from "@/lib/crew-schedule-core";

const id = z.string().regex(/^\d{1,24}$/);
const text = z.string().min(1).max(300).nullable();
const count = z.int().min(0).max(1_000_000);
const amount = z.number().nonnegative().max(1e10);
const timestamp = z.string().regex(/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d{1,9})?$/).nullable();
const summary = z.strictObject({
  routeId: id, day: z.iso.date(), driverId: id.nullable(), driver: text, driverKey: text,
  resource: text, truck: text, status: text, start: timestamp, end: timestamp,
  customers: count.nullable(), stops: count, meters: amount.nullable(), elapsed: amount.nullable(), work: amount.nullable(),
});
const metrics = z.strictObject({
  total: count, missed: count, late: count, short: count, exception: count, open: count,
  timed: count, windowed: count, planned: count, plannedSeconds: amount, actualSeconds: amount,
}).refine(m => m.short <= m.timed && m.late <= m.windowed && m.missed + m.exception <= m.total &&
  Math.max(m.open, m.timed, m.windowed, m.planned) <= m.total);
export type ArchiveSummary = z.infer<typeof summary>;
export type ArchiveMetrics = z.infer<typeof metrics>;
export type ArchiveRow = ArchiveSummary & { revision: number; metrics: ArchiveMetrics | null };
export class ArchiveError extends Error {}
const batch = z.string().min(1).max(60);
const inputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), fromDay: z.iso.date(), toDay: z.iso.date(),
    mode: z.enum(["routes", "missing", "refresh"]), total: count.min(1).max(30000) }),
  z.strictObject({ action: z.literal("page"), runId: batch, page: count.min(1), rows: z.array(summary).min(1).max(30) }),
  z.strictObject({ action: z.literal("details"), runId: batch,
    details: z.array(z.strictObject({ routeId: id, metrics })).min(1).max(30) }),
  z.strictObject({ action: z.literal("link"), driverId: id, rowId: batch.nullable() }),
]);

export async function saveArchive(input: unknown, userId: string) {
  const data = inputSchema.parse(input);
  if (data.action === "start") {
    const { fromDay, toDay, mode, total } = data;
    if (fromDay > toDay || toDay > getWarehouseTodayIso()) throw new ArchiveError("Choose a past or current range.");
    const run = await prisma.routeArchiveRun.create({ data: { fromDay, toDay, mode, total, userId } });
    return { runId: run.id };
  }
  if (data.action === "link") {
    const { driverId, rowId } = data;
    if (rowId) {
      const row = await prisma.crewScheduleRow.findFirst({ where: { id: rowId, kind: "employee" } });
      if (!row || !await prisma.routeArchive.findFirst({ where: { driverId, current: true } })) {
        throw new ArchiveError("Choose an existing driver and crew member.");
      }
      await prisma.routeArchiveDriver.upsert({ where: { driverId }, create: { driverId, rowId, userId }, update: { rowId, userId } });
    } else await prisma.routeArchiveDriver.deleteMany({ where: { driverId } });
    return { linked: !!rowId };
  }
  return prisma.$transaction(async tx => {
    const run = await tx.routeArchiveRun.findFirst({ where: { id: data.runId, userId, finishedAt: null } });
    if (!run) throw new ArchiveError("This sync is no longer open. Start another sync.");
    const rows = data.action === "page" ? data.rows : data.details;
    const ids = rows.map(row => row.routeId);
    if (new Set(ids).size !== ids.length) throw new ArchiveError("Duplicate Archive routes.");
    const existing = await tx.routeArchive.findMany({ where: { current: true, routeId: { in: ids } } });
    const byId = new Map(existing.map(row => [row.routeId, row]));
    let { saved, changed, pending } = run;
    const needed: string[] = [];
    const checkedAt = new Date();
    if (data.action === "page") {
      if ((data.page - 1) * 30 !== saved || ids.length !== Math.min(30, run.total - saved)) {
        throw new ArchiveError("Unexpected Archive page. Restart this range.");
      }
      for (const row of data.rows) {
        const { routeId, day, driverId } = row;
        const prev = byId.get(routeId);
        if (day < run.fromDay || day > run.toDay || prev?.checkedRunId === run.id ||
            (prev && prev.checkedAt > run.startedAt)) throw new ArchiveError("Overlapping sync or unexpected dates. Restart this range.");
        const same = prev && isDeepStrictEqual(prev.summary, row);
        if (same) {
          await tx.routeArchive.update({ where: { routeId_revision: { routeId, revision: prev.revision } },
            data: { checkedAt, checkedRunId: run.id } });
        } else {
          if (prev) await tx.routeArchive.update({ where: { routeId_revision: { routeId, revision: prev.revision } }, data: { current: false } });
          await tx.routeArchive.create({ data: { routeId, revision: (prev?.revision ?? 0) + 1, day,
            driverId, summary: row, runId: run.id, checkedRunId: run.id, checkedAt } });
          changed++;
        }
        if (row.stops && (run.mode === "refresh" || (run.mode === "missing" && !(same && prev.metrics)))) needed.push(routeId);
      }
      pending = pending.concat(needed);
      saved += ids.length;
    } else {
      if (saved !== run.total || !isDeepStrictEqual(pending.slice(0, ids.length).sort(), ids.slice().sort())) {
        throw new ArchiveError("Unexpected Archive details. Restart this range.");
      }
      for (const row of data.details) {
        const { routeId, metrics } = row;
        const prev = byId.get(routeId);
        if (!prev || prev.checkedRunId !== run.id || metrics.total > (prev.summary as ArchiveSummary).stops) {
          throw new ArchiveError("Assignments changed. Sync this range again.");
        }
        const where = { routeId_revision: { routeId, revision: prev.revision } };
        if (!prev.metrics) await tx.routeArchive.update({ where, data: { metrics } });
        else if (!isDeepStrictEqual(prev.metrics, metrics)) {
          await tx.routeArchive.update({ where, data: { current: false } });
          await tx.routeArchive.create({ data: { routeId, revision: prev.revision + 1, day: prev.day,
            driverId: prev.driverId, summary: prev.summary as ArchiveSummary, metrics, runId: run.id, checkedRunId: run.id, checkedAt } });
        }
      }
      pending = pending.slice(ids.length);
    }
    const complete = saved === run.total && !pending.length;
    await tx.routeArchiveRun.update({ where: { id: run.id }, data: { saved, changed, pending, finishedAt: complete ? checkedAt : null } });
    return { complete, saved, total: run.total, needed, remaining: pending.length, changed };
  }, { isolationLevel: "Serializable", timeout: 15000 });
}

export async function archiveHistory(from: string, to: string) {
  const [rows, links, crew, runs] = await Promise.all([
    prisma.routeArchive.findMany({ where: { day: { gte: from, lte: to }, current: true },
      orderBy: [{ day: "desc" }, { routeId: "desc" }], select: { summary: true, metrics: true, revision: true } }),
    prisma.routeArchiveDriver.findMany({ select: { driverId: true, rowId: true } }),
    prisma.crewScheduleRow.findMany({ where: { kind: "employee" }, orderBy: { name: "asc" },
      select: { id: true, name: true, isArchived: true } }),
    prisma.routeArchiveRun.findMany({ orderBy: { startedAt: "desc" }, take: 5,
      select: { id: true, fromDay: true, toDay: true, total: true, saved: true, pending: true, finishedAt: true, updatedAt: true } }),
  ]);
  return { rows: rows.map(row => ({ ...row.summary as ArchiveSummary, revision: row.revision, metrics: row.metrics as ArchiveMetrics | null })),
    links, crew, runs: runs.map(({ pending, ...run }) => ({ ...run, remaining: pending.length })) };
}
