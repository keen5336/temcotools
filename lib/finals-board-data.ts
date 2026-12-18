import { prisma } from "@/lib/db/warehouse";
import { finalsBoardRoutes } from "./finals-board";

export type FinalsBoardData = NonNullable<Awaited<ReturnType<typeof getFinalsBoard>>>;

export async function getFinalsBoard(id: string) {
  const report = await prisma.finalsReport.findUnique({
    where: { id },
    select: {
      id: true, dispatchDate: true, title: true, archivedAt: true, manifestRevision: true, amendmentCount: true,
      manifestSnapshot: { select: { items: {
        where: { isServiceOrAccessory: false }, orderBy: { rowIndex: "asc" },
        select: { id: true, routeCode: true, driverName: true, stopNumber: true, customerOrderNumber: true, dwoNumber: true,
          clientName: true, sku: true, description: true, qty: true, isServiceOrAccessory: true },
      } } },
      items: { where: { removedInAmendment: null }, orderBy: { lpn: "asc" }, select: {
        id: true, lane: true, routeCode: true, driverName: true, stopNumber: true, customerOrderNumber: true,
        sku: true, description: true, lpn: true, inventoryStatus: true, finalizedAt: true, finalizedMethod: true, removedInAmendment: true,
      } },
    },
  });
  if (!report) return null;
  const orders = [...new Set(report.manifestSnapshot.items.map(item => item.customerOrderNumber).filter(Boolean))];
  const [inventory, sync, latest] = await Promise.all([
    prisma.wmsInventoryItem.findMany({
      where: { OR: [{ asnOnly: false }, { asnOpen: true }], orderNumber: { in: orders, mode: "insensitive" } },
      orderBy: [{ receivedDate: "desc" }, { lpn: "asc" }],
      select: { lpn: true, orderNumber: true, sku: true, status: true, reportPending: true },
    }),
    prisma.wmsInventorySync.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.routeManifestSnapshot.findFirst({ where: { manifestDate: report.dispatchDate }, orderBy: { revision: "desc" }, select: { revision: true } }),
  ]);
  const routes = finalsBoardRoutes(report.manifestSnapshot.items, report.items.map(item => ({
    ...item, finalizedAt: item.finalizedAt?.toISOString() ?? null,
    finalizedMethod: item.finalizedMethod === "manual_ui" ? "manual_ui" : item.finalizedMethod === "camera" ? "camera" : item.finalizedMethod === "scan" ? "scan" : null,
  })), inventory);
  return {
    id: report.id, title: report.title, dispatchDate: report.dispatchDate, archived: !!report.archivedAt,
    revision: report.manifestRevision, latestRevision: latest?.revision ?? report.manifestRevision, amendments: report.amendmentCount,
    inventoryAt: sync?.createdAt.toISOString() ?? null, checkedAt: new Date().toISOString(), routes,
  };
}
