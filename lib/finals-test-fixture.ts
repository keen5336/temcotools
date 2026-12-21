import type { PrismaClient } from "@prisma/client";
import { warehouseCalendarDay } from "./pick-waves-manifest-core";
import { sthPlan } from "./sth";

// Use only with the isolated PostgreSQL fixtures in the Finals integration tests.
export async function completeFinalsSyncs(db: PrismaClient, userId: string, dispatch: string) {
  const wms = await db.wmsInventorySync.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
  await db.wmsInventorySync.update({ where: { id: wms.id }, data: { asnSummary: { shipments: 0 } } });
  const dates = sthPlan(dispatch, "morning", warehouseCalendarDay()).dates;
  const now = new Date();
  const common = { userId, phase: "complete", startedAt: now, finishedAt: now };
  const dmp = await db.dmpSync.create({ data: {
    ...common, plan: { mode: "morning", dispatch, inventoryAt: wms.createdAt.toISOString() }, deferred: [],
  } });
  const sth = await db.sthSync.create({ data: {
    ...common, mode: "morning", dispatch,
    state: { dates, dayIndex: dates.length, rows: [], targets: [],
      mars: { batchId: "fixture", at: now.toISOString(), rows: [{ orderNumber: "fixture" }] } },
  } });
  return { dmp, sth };
}
