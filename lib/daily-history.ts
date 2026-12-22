import { Prisma } from "@prisma/client";
import { prisma } from "./db/warehouse";
import { parseLookup } from "./dmp-core";
import { readCycle } from "./daily-cycle";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { offsetDay, warehouseDayRange } from "./warehouse-days";

// Only the explicit History shortcut jumps back to the last count or closure. The
// catalog, live stage links and a calendar selection of today share one view.
export function dailyProgressDay(input?: string, today = warehouseCalendarDay()) {
  const requested = input === undefined || input === "today" ? today : parseLookup("date", input)?.query;
  if (input !== "history" && (!requested || requested > today)) return null;
  return prisma.$transaction(
    async (tx) => {
      const yesterday = offsetDay(today, -1);
      const last = requested
        ? null
        : await tx.propertyAudit.findFirst({
            where: { mode: { in: ["walk", "recovery"] }, startedAt: { lt: warehouseDayRange(today).gte } },
            orderBy: { startedAt: "desc" },
            select: { startedAt: true },
          });
      const lastClose = requested
        ? null
        : await tx.dailyClosure.findFirst({
            where: { reopenedAt: null, day: { lt: today } },
            orderBy: { day: "desc" },
            select: { day: true },
          });
      const lastCount = last ? warehouseCalendarDay(last.startedAt) : "";
      const recent = lastClose && lastClose.day > lastCount ? lastClose.day : lastCount;
      const day = requested ?? (recent || yesterday);
      const end = offsetDay(day, 3) < today ? offsetDay(day, 3) : today;
      const week = Array.from({ length: 7 }, (_, i) => offsetDay(end, i - 6));
      const range = { gte: warehouseDayRange(week[0]).gte, lt: warehouseDayRange(end).lt };
      const runs = await tx.propertyAudit.findMany({
        where: { startedAt: range, mode: { in: ["walk", "recovery", "cancelled"] } },
        orderBy: { startedAt: "desc" },
        select: {
          id: true,
          startedAt: true,
          finishedAt: true,
          notes: true,
          mode: true,
          dispatchDate: true,
          _count: { select: { observations: true } },
        },
      });
      const reports = await tx.finalsReport.findMany({
        where: { createdAt: range },
        orderBy: [{ archivedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
        select: { dispatchDate: true, createdAt: true },
      });
      const pulls = await tx.wmsInventorySync.findMany({
        where: { createdAt: range, uniqueLpns: { gt: 0 }, asnSummary: { not: Prisma.AnyNull } },
        select: { createdAt: true },
      });
      const synced = new Set(pulls.map((p) => warehouseCalendarDay(p.createdAt)));
      const closed = new Set(
        (
          await tx.dailyClosure.findMany({
            where: { reopenedAt: null, day: { gte: week[0], lte: end } },
            select: { day: true },
          })
        ).map((c) => c.day),
      );
      const dates = week.map((date) => ({
        date,
        closed: closed.has(date),
        wms: synced.has(date),
        counts: runs.filter((r) => warehouseCalendarDay(r.startedAt) === date && r.mode !== "cancelled")
          .length,
        finals: reports.filter((r) => warehouseCalendarDay(r.createdAt) === date).length,
      }));
      // Live progress polls the admin endpoint. Never reconstruct it as a past count.
      if (day === today && !closed.has(day)) return { today, day, dates, history: null };
      const counts = runs.filter((r) => warehouseCalendarDay(r.startedAt) === day);
      const dayReports = reports.filter((r) => warehouseCalendarDay(r.createdAt) === day);
      const dispatch = counts.find((c) => c.mode === "walk")?.dispatchDate;
      const final = dayReports.find((r) => r.dispatchDate === dispatch) ?? dayReports[0];
      const cycle = await readCycle(tx, day, { dispatch: final?.dispatchDate });
      return { today, day, dates, history: { counts, cycle } };
    },
    { isolationLevel: "RepeatableRead", timeout: 15000 },
  );
}
export type ProgressDay = NonNullable<Awaited<ReturnType<typeof dailyProgressDay>>>;
