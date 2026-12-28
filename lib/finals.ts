import { checklistRelations, lockFinal, manifestChecks, readManifestChecks } from "./finals-checklist";
import { approvedRoutes, savedDispatch } from "./dispatch-staging";
import { createHash } from "node:crypto";
import { finalsReadiness } from "./finals-readiness";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/warehouse";
import type { RelayOwner } from "@/lib/api-relay/control";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { normalizeManifestDate, type ManifestRouteSummary } from "@/lib/manifests-core";
import { listManifestDates } from "@/lib/manifests";
import { formatWmsDispatchDate, parseWmsRoutesPayload } from "@/lib/pick-waves-wms";
import { dispatchLayout } from "./staging-editor";
import { pendingTruck, parseWmsWarehouseRoutesPayload } from "@/lib/staging-lanes-core";
import { ensureStagingLaneState } from "@/lib/staging-lanes";
import {
  buildFinalsItemsFromManifest,
  compareLanes,
  computeFinalsAmendmentDiff,
  matchFinalsScan,
  summarizeFinalsItems,
  UNASSIGNED_LANE,
  type FinalsManifestSourceItem,
  type FinalsItemLike,
  type FinalsMethod,
  type FinalsOverallSummary,
} from "@/lib/finals-core";

export class FinalsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "FinalsError";
    this.status = status;
  }
}

export type FinalsReportListEntry = {
  id: string;
  dispatchDate: string;
  title: string;
  manifestRevision: number;
  latestManifestRevision: number | null;
  hasNewerManifest: boolean;
  laneSource: string;
  skippedServiceCount: number;
  skippedNoLpnCount: number;
  amendmentCount: number;
  amendedAt: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  summary: Omit<FinalsOverallSummary, "lanes">;
};

export type FinalsReportDetail = {
  id: string;
  dispatchDate: string;
  title: string;
  manifestSnapshotId: string;
  manifestRevision: number;
  latestManifestRevision: number | null;
  hasNewerManifest: boolean;
  inventorySync: {
    id: string;
    filename: string;
    uniqueLpns: number;
    createdAt: string;
  } | null;
  laneSource: string;
  skippedServiceCount: number;
  skippedNoLpnCount: number;
  amendmentCount: number;
  amendedAt: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  summary: FinalsOverallSummary;
  items: FinalsItemLike[];
  recentScans: {
    id: string;
    itemId: string | null;
    lane: string | null;
    scannedValue: string;
    method: string;
    outcome: string;
    message: string | null;
    userName: string | null;
    createdAt: string;
  }[];
  amendments: {
    id: string;
    amendmentNumber: number;
    fromManifestRevision: number;
    toManifestRevision: number;
    addedCount: number;
    removedCount: number;
    movedLaneCount: number;
    createdBy: string | null;
    createdAt: string;
  }[];
};

function mapItem(row: {
  id: string;
  lane: string;
  routeCode: string;
  driverName: string | null;
  stopNumber: number;
  customerOrderNumber: string;
  dwoNumber: string | null;
  clientName: string;
  lpn: string;
  sku: string;
  description: string;
  trackingNumber: string | null;
  vendor: string | null;
  inventoryStatus: string | null;
  finalizedAt: Date | null;
  finalizedMethod: string | null;
  manualNote: string | null;
  addedInAmendment: number;
  removedInAmendment: number | null;
  finalizedByUser: { displayName: string } | null;
}): FinalsItemLike {
  return {
    id: row.id,
    lane: row.lane,
    routeCode: row.routeCode,
    driverName: row.driverName,
    stopNumber: row.stopNumber,
    customerOrderNumber: row.customerOrderNumber,
    dwoNumber: row.dwoNumber,
    clientName: row.clientName,
    lpn: row.lpn,
    sku: row.sku,
    description: row.description,
    trackingNumber: row.trackingNumber,
    vendor: row.vendor,
    inventoryStatus: row.inventoryStatus,
    finalizedAt: row.finalizedAt?.toISOString() ?? null,
    finalizedMethod: row.finalizedMethod === "manual_ui" ? "manual_ui" : row.finalizedMethod === "camera" ? "camera" : row.finalizedMethod === "scan" ? "scan" : null,
    finalizedBy: row.finalizedByUser?.displayName ?? null,
    manualNote: row.manualNote,
    addedInAmendment: row.addedInAmendment,
    removedInAmendment: row.removedInAmendment,
  };
}

function sortItems(items: FinalsItemLike[]): FinalsItemLike[] {
  return [...items].sort(
    (a, b) =>
      compareLanes(a.lane, b.lane) ||
      a.stopNumber - b.stopNumber ||
      a.customerOrderNumber.localeCompare(b.customerOrderNumber) ||
      a.lpn.localeCompare(b.lpn),
  );
}

async function resolveLaneMapForManifest(options: {
  dispatchDate: string;
  manifestId: string;
  manifestRoutes: readonly ManifestRouteSummary[];
  owner?: RelayOwner;
  connectionId?: string;
}): Promise<{ laneByRoute: Map<string, string | null>; laneSource: "wms" | "staging_rules" }> {
  const laneByRoute = new Map<string, string | null>();
  let laneSource: "wms" | "staging_rules" = "staging_rules";

  // Keep the same reviewed truck mapping when an SH code arrives.
  const saved = await savedDispatch(prisma, options.dispatchDate);
  const local = saved.revision || options.manifestRoutes.some(r => pendingTruck(r.routeCode));
  if (options.owner && !local) {
    try {
      const status = await getRelayStatus(options.owner);
      const wmsConnections = status.connections.filter((c) => c.relayId === "wms" && c.ready);
      const selected = options.connectionId
        ? wmsConnections.find((c) => c.id === options.connectionId)
        : wmsConnections[0];
      if (selected) {
        // Try Dispatch Board first for the exact dispatch date
        const wmsDate = formatWmsDispatchDate(options.dispatchDate);
        const boardRes = (await requestViaRelay(options.owner, selected.id, "get_delivery_routes", {
          dispatchDate: wmsDate,
        })) as { ok?: boolean; status?: number; body?: string };
        if (boardRes?.ok && boardRes.body && (!boardRes.status || (boardRes.status >= 200 && boardRes.status < 300))) {
          const parsed = parseWmsRoutesPayload(boardRes.body);
          for (const [route, loc] of parsed.loadLocationByRoute.entries()) {
            if (loc) laneByRoute.set(route.trim().toUpperCase(), loc.trim());
          }
        }
        // Supplement with Warehouse Routes table (has StagingLocation even before dispatch board populates)
        if (laneByRoute.size === 0) {
          const whRes = (await requestViaRelay(options.owner, selected.id, "get_warehouse_routes", {})) as {
            ok?: boolean;
            status?: number;
            body?: string;
          };
          if (whRes?.ok && whRes.body && (!whRes.status || (whRes.status >= 200 && whRes.status < 300))) {
            const whRoutes = parseWmsWarehouseRoutesPayload(whRes.body);
            for (const r of whRoutes) {
              if (r.stagingLocation) laneByRoute.set(r.routeNumber.trim().toUpperCase(), r.stagingLocation.trim());
            }
          }
        }
        if (laneByRoute.size > 0) {
          laneSource = "wms";
        }
      }
    } catch {
      // Fall back to Staging Lanes rules cleanly
    }
  }

  // 2. Fill any routes not yet mapped using saved Staging Lanes configuration & locks
  const { config, lanes: rules } = await ensureStagingLaneState();
  const routes = approvedRoutes(options.manifestRoutes, options.manifestId, saved);
  const plan = dispatchLayout({
    rules,
    config,
    previous: saved.assignments, manifestRoutes: routes,
  }, saved.manifestId === options.manifestId);
  if (local && plan.warnings.length) throw new FinalsError(plan.warnings[0], 409);
  for (const assignment of plan.assignments) {
    const code = assignment.routeCode.trim().toUpperCase();
    if (!laneByRoute.has(code) && assignment.targetLane) {
      laneByRoute.set(code, assignment.targetLane);
    }
  }

  routes.forEach((r,i) => {
    const original = options.manifestRoutes[i].routeCode;
    if (original !== r.routeCode) laneByRoute.set(original, laneByRoute.get(r.routeCode) ?? null);
  });
  return { laneByRoute, laneSource };
}

export async function listFinalsWorkspace(options: { includeArchived?: boolean } = {}) {
  const [reports, manifestDates, latestInventorySync] = await Promise.all([
    prisma.finalsReport.findMany({
      where: options.includeArchived ? {} : { archivedAt: null },
      orderBy: [{ dispatchDate: "desc" }, { createdAt: "desc" }],
      include: {
        ...checklistRelations,
        createdByUser: { select: { displayName: true } },
        items: {
          select: {
            id: true,
            lane: true,
            routeCode: true,
            driverName: true,
            stopNumber: true,
            customerOrderNumber: true,
            dwoNumber: true,
            clientName: true,
            lpn: true,
            sku: true,
            description: true,
            trackingNumber: true,
            vendor: true,
            inventoryStatus: true,
            finalizedAt: true,
            finalizedMethod: true,
            manualNote: true,
            addedInAmendment: true,
            removedInAmendment: true,
            finalizedByUser: { select: { displayName: true } },
          },
        },
      },
    }),
    listManifestDates(),
    prisma.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      include: { syncedByUser: { select: { displayName: true } } },
    }),
  ]);

  const latestManifestRevByDate = new Map<string, number>();
  for (const d of manifestDates) {
    latestManifestRevByDate.set(d.manifestDate, d.latestRevision);
  }

  const reportEntries: FinalsReportListEntry[] = reports.map((r) => {
    const checks = manifestChecks({ ...r, items: r.items.filter(i => i.removedInAmendment === null) });
    const mappedItems = [...r.items.map(mapItem), ...checks];
    const fullSummary = summarizeFinalsItems(mappedItems);
    const { lanes: _unused, ...summary } = fullSummary;
    void _unused;
    const latestRev = latestManifestRevByDate.get(r.dispatchDate) ?? null;
    return {
      id: r.id,
      dispatchDate: r.dispatchDate,
      title: r.title,
      manifestRevision: r.manifestRevision,
      latestManifestRevision: latestRev,
      hasNewerManifest: latestRev !== null && latestRev > r.manifestRevision,
      laneSource: r.laneSource,
      skippedServiceCount: r.skippedServiceCount,
      skippedNoLpnCount: checks.filter(i => !i.finalizedAt).length,
      amendmentCount: r.amendmentCount,
      amendedAt: r.amendedAt?.toISOString() ?? null,
      completedAt: summary.completed ? r.completedAt?.toISOString() ?? null : null,
      archivedAt: r.archivedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdByUser?.displayName ?? null,
      summary,
    };
  });

  return {
    reports: reportEntries,
    manifestDates,
    latestInventorySync: latestInventorySync
      ? {
          id: latestInventorySync.id,
          filename: latestInventorySync.filename,
          uniqueLpns: latestInventorySync.uniqueLpns,
          createdAt: latestInventorySync.createdAt.toISOString(),
          syncedBy: latestInventorySync.syncedByUser?.displayName ?? null,
        }
      : null,
  };
}

export async function getFinalsReportDetail(id: string): Promise<FinalsReportDetail | null> {
  const report = await prisma.finalsReport.findUnique({
    where: { id },
    include: {
      createdByUser: { select: { displayName: true } },
      manifestSnapshot: checklistRelations.manifestSnapshot,
      inventorySync: { select: { id: true, filename: true, uniqueLpns: true, createdAt: true } },
      items: {
        include: { finalizedByUser: { select: { displayName: true } } },
      },
      scans: {
        orderBy: { createdAt: "desc" },
        take: 40,
        include: { user: { select: { displayName: true } } },
      },
      amendments: {
        orderBy: { amendmentNumber: "desc" },
        include: { createdByUser: { select: { displayName: true } } },
      },
    },
  });
  if (!report) return null;

  const latestManifest = await prisma.routeManifestSnapshot.findFirst({
    where: { manifestDate: report.dispatchDate },
    orderBy: { revision: "desc" },
    select: { revision: true },
  });

  const decisions = await prisma.finalsScanLog.findMany({
    ...checklistRelations.scans, where: { reportId: id, ...checklistRelations.scans.where },
  });
  const checks = manifestChecks({ ...report, scans: decisions, items: report.items.filter(i => i.removedInAmendment === null) });
  const mappedItems = sortItems([...report.items.map(mapItem), ...checks]);
  const summary = summarizeFinalsItems(mappedItems);
  const latestRev = latestManifest?.revision ?? null;

  return {
    id: report.id,
    dispatchDate: report.dispatchDate,
    title: report.title,
    manifestSnapshotId: report.manifestSnapshotId,
    manifestRevision: report.manifestRevision,
    latestManifestRevision: latestRev,
    hasNewerManifest: latestRev !== null && latestRev > report.manifestRevision,
    inventorySync: report.inventorySync
      ? {
          id: report.inventorySync.id,
          filename: report.inventorySync.filename,
          uniqueLpns: report.inventorySync.uniqueLpns,
          createdAt: report.inventorySync.createdAt.toISOString(),
        }
      : null,
    laneSource: report.laneSource,
    skippedServiceCount: report.skippedServiceCount,
    skippedNoLpnCount: checks.filter(i => !i.finalizedAt).length,
    amendmentCount: report.amendmentCount,
    amendedAt: report.amendedAt?.toISOString() ?? null,
    completedAt: summary.completed ? report.completedAt?.toISOString() ?? null : null,
    archivedAt: report.archivedAt?.toISOString() ?? null,
    createdAt: report.createdAt.toISOString(),
    updatedAt: report.updatedAt.toISOString(),
    createdBy: report.createdByUser?.displayName ?? null,
    summary,
    items: mappedItems,
    recentScans: report.scans.map((s) => ({
      id: s.id,
      itemId: s.itemId,
      lane: s.lane,
      scannedValue: s.method === "manifest" ? "Manifest review" : s.scannedValue,
      method: s.method,
      outcome: s.outcome,
      message: s.message,
      userName: s.user?.displayName ?? null,
      createdAt: s.createdAt.toISOString(),
    })),
    amendments: report.amendments.map((a) => ({
      id: a.id,
      amendmentNumber: a.amendmentNumber,
      fromManifestRevision: a.fromManifestRevision,
      toManifestRevision: a.toManifestRevision,
      addedCount: a.addedCount,
      removedCount: a.removedCount,
      movedLaneCount: a.movedLaneCount,
      createdBy: a.createdByUser?.displayName ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

async function matchInventory(items: FinalsManifestSourceItem[], tx: Prisma.TransactionClient = prisma) {
  const orderNumbers = [
    ...new Set(
      items
        .filter((i) => !i.isServiceOrAccessory)
        .map((i) => i.customerOrderNumber)
        .filter(Boolean),
    ),
  ];

  const inventoryRows = orderNumbers.length
    ? await tx.wmsInventoryItem.findMany({
        where: { OR: [{ asnOnly: false }, { asnOpen: true }], orderNumber: { in: orderNumbers, mode: "insensitive" } },
      })
    : [];

  return buildFinalsItemsFromManifest({
    manifestItems: items,
    inventoryRows,
    laneByRoute: new Map(),
  });
}

async function readFinalsSources(tx: Prisma.TransactionClient, dispatchDate: string) {
  const [latestManifest, latestSync, existing, checks] = await Promise.all([
    tx.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatchDate }, orderBy: { revision: "desc" },
      include: { items: { orderBy: { rowIndex: "asc" } } },
    }),
    tx.wmsInventorySync.findFirst({ orderBy: { createdAt: "desc" } }),
    tx.finalsReport.findMany({
      where: { dispatchDate }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, archivedAt: true },
    }),
    finalsReadiness(tx, dispatchDate),
  ]);
  const built = latestManifest && latestSync ? await matchInventory(latestManifest.items, tx) : null;
  const reviewId = createHash("sha256").update(JSON.stringify([
    checks.snapshot, checks.status.ready, built?.items, existing.map(r => r.id),
  ])).digest("hex");
  return { latestManifest, latestSync, built, existing, reviewId, checks };
}

function loadFinalsSources(dispatch: string) {
  return prisma.$transaction((tx) => readFinalsSources(tx, dispatch), { isolationLevel: "RepeatableRead", timeout: 20000 });
}

export type FinalsPreview = Awaited<ReturnType<typeof previewFinalsReport>>;

export async function previewFinalsReport(rawDate: string) {
  const dispatchDate = normalizeManifestDate(rawDate);
  const { latestManifest: manifest, latestSync: sync, built, existing, reviewId, checks } = await loadFinalsSources(dispatchDate);
  const recent = existing.find(row => !row.archivedAt);
  const loaded = manifest?.lastLoadedAt ?? manifest?.createdAt;
  return {
    dispatchDate, reviewId, readiness: checks.status,
    existing: recent ? { id: recent.id, title: recent.title } : null,
    manifest: manifest && loaded ? {
      revision: manifest.revision, routeCount: manifest.routeCount, physicalCount: manifest.physicalCount,
      loadedAt: loaded.toISOString(), fresh: checks.status.manifestReady,
    } : null,
    inventory: sync ? { uniqueLpns: sync.uniqueLpns, createdAt: sync.createdAt.toISOString(), fresh: checks.status.inventoryReady } : null,
    counts: built ? {
      lpns: built.items.length, services: built.skippedServiceCount, missing: built.skippedNoLpnCount,
      routes: new Set(manifest?.items.filter(i => !i.isServiceOrAccessory).map(item => item.routeCode)).size,
    } : null,
    unmatched: built?.unmatchedSamples ?? [],
  };
}

export async function createFinalsReport(options: {
  dispatchDate: string;
  title?: string;
  reviewId?: string;
  userId: string;
  owner?: RelayOwner;
  connectionId?: string;
}) {
  const dispatchDate = normalizeManifestDate(options.dispatchDate);

  const { latestManifest, latestSync, existing, built, reviewId, checks } = await loadFinalsSources(dispatchDate);
  const existingCount = existing.length;
  if (options.reviewId && reviewId !== options.reviewId) {
    throw new FinalsError("The sources or Finals list changed. Review the latest counts before creating this Final.", 409);
  }
  if (!latestManifest) {
    throw new FinalsError(
      `No Route Manifest has been loaded for ${dispatchDate}. Load it from Route Planner via Connect Temco -> Load Manifest first.`,
      400,
    );
  }
  if (!latestSync) {
    throw new FinalsError(
      "WMS Inventory has not been synced yet. Sync Inventory Manager before creating a Final so LPNs can be matched.",
      400,
    );
  }

  if (!checks.status.ready) throw new FinalsError(checks.status.message, 409);
  if (!built || (!built.items.length && !built.skippedNoLpnCount)) {
    throw new FinalsError(
      `No physical items found for ${dispatchDate} (Manifest Rev #${latestManifest.revision}). Check the manifest.`,
      400,
    );
  }

  const manifestRoutes = (Array.isArray(latestManifest.routesJson) ? latestManifest.routesJson : []) as ManifestRouteSummary[];
  const { laneByRoute, laneSource } = await resolveLaneMapForManifest({
    dispatchDate,
    manifestRoutes, manifestId: latestManifest.id,
    owner: options.owner,
    connectionId: options.connectionId,
  });

  for (const item of built.items) item.lane = laneByRoute.get(item.routeCode) || UNASSIGNED_LANE;

  const defaultTitle = existingCount === 0 ? `${dispatchDate} Final` : `${dispatchDate} Final #${existingCount + 1}`;
  const title = options.title?.trim() || defaultTitle;

  // Lane lookup can take time. Recheck the reviewed inputs in the write transaction.
  const created = await prisma.$transaction(async (tx) => {
    const current = await readFinalsSources(tx, dispatchDate);
    if (!current.checks.status.ready || current.reviewId !== reviewId)
      throw new FinalsError("The sources or Finals list changed. Check all four sources again.", 409);
    return tx.finalsReport.create({
      data: {
        dispatchDate,
        title,
        generationSources: { ...current.checks.snapshot, laneByRoute: Object.fromEntries(laneByRoute) },
        manifestSnapshotId: latestManifest.id,
        manifestRevision: latestManifest.revision,
        inventorySyncId: latestSync.id,
        laneSource,
        skippedServiceCount: built.skippedServiceCount,
        skippedNoLpnCount: built.skippedNoLpnCount,
        createdByUserId: options.userId,
        items: !built.items.length ? undefined : {
          createMany: {
            data: built.items.map((item) => ({
              lane: item.lane,
              routeCode: item.routeCode,
              driverName: item.driverName,
              stopNumber: item.stopNumber,
              customerOrderNumber: item.customerOrderNumber,
              dwoNumber: item.dwoNumber,
              clientName: item.clientName,
              lpn: item.lpn,
              sku: item.sku,
              description: item.description,
              trackingNumber: item.trackingNumber,
              vendor: item.vendor,
              inventoryStatus: item.inventoryStatus,
              addedInAmendment: 0,
            })),
          },
        },
      },
      select: { id: true },
    });
  }, { isolationLevel: "RepeatableRead", timeout: 20000 });

  const detail = await getFinalsReportDetail(created.id);
  if (!detail) throw new FinalsError("Failed to reload created Finals report.", 500);
  return {
    report: detail,
    unmatchedSamples: built.unmatchedSamples,
  };
}

export async function amendFinalsReport(options: {
  id: string;
  userId: string;
  owner?: RelayOwner;
  connectionId?: string;
}) {
  const existing = await prisma.finalsReport.findUnique({
    where: { id: options.id },
    include: { items: true },
  });
  if (!existing) throw new FinalsError("Finals report not found.", 404);
  if (existing.archivedAt) throw new FinalsError("Archived Finals reports cannot be amended.", 400);

  const [latestManifest, latestSync] = await Promise.all([
    prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate: existing.dispatchDate },
      orderBy: { revision: "desc" },
      include: { items: { orderBy: { rowIndex: "asc" } } },
    }),
    prisma.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
    }),
  ]);

  if (!latestManifest) {
    throw new FinalsError(`No Route Manifest found for ${existing.dispatchDate}.`, 400);
  }

  const manifestRoutes = (Array.isArray(latestManifest.routesJson) ? latestManifest.routesJson : []) as ManifestRouteSummary[];
  const { laneByRoute, laneSource } = await resolveLaneMapForManifest({
    dispatchDate: existing.dispatchDate,
    manifestRoutes, manifestId: latestManifest.id,
    owner: options.owner,
    connectionId: options.connectionId,
  });

  const built = await matchInventory(latestManifest.items);
  for (const item of built.items) item.lane = laneByRoute.get(item.routeCode) || UNASSIGNED_LANE;

  const diff = computeFinalsAmendmentDiff(existing.items, built.items);
  const changed =
    latestManifest.revision !== existing.manifestRevision ||
    diff.toAdd.length > 0 ||
    diff.toRemove.length > 0 ||
    diff.toUpdate.length > 0;

  if (!changed) {
    const report = await getFinalsReportDetail(existing.id);
    return { changed: false as const, amendment: null, report };
  }

  const nextAmendmentNum = existing.amendmentCount + 1;
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    await lockFinal(tx, existing.id);
    const locked = await tx.finalsReport.findUniqueOrThrow({ where: { id: existing.id } });
    if (locked.archivedAt || locked.amendmentCount !== existing.amendmentCount) {
      throw new FinalsError("Final changed. Refresh before amending.", 409);
    }
    if (diff.toAdd.length > 0) {
      await tx.finalsItem.createMany({
        data: diff.toAdd.map((item) => ({
          reportId: existing.id,
          lane: item.lane,
          routeCode: item.routeCode,
          driverName: item.driverName,
          stopNumber: item.stopNumber,
          customerOrderNumber: item.customerOrderNumber,
          dwoNumber: item.dwoNumber,
          clientName: item.clientName,
          lpn: item.lpn,
          sku: item.sku,
          description: item.description,
          trackingNumber: item.trackingNumber,
          vendor: item.vendor,
          inventoryStatus: item.inventoryStatus,
          addedInAmendment: nextAmendmentNum,
        })),
      });
    }

    if (diff.toRemove.length > 0) {
      await tx.finalsItem.updateMany({
        where: { id: { in: diff.toRemove.map((r) => r.id) } },
        data: { removedInAmendment: nextAmendmentNum },
      });
    }

    for (const u of diff.toUpdate) {
      await tx.finalsItem.update({
        where: { id: u.existing.id },
        data: {
          ...u.next,
          // Status changes are displayed on the board. Keep the original capture for retained LPNs.
          inventoryStatus: u.existing.inventoryStatus,
        },
      });
    }

    const activeTotal = await tx.finalsItem.count({
      where: { reportId: existing.id, removedInAmendment: null },
    });
    const activeRemaining = await tx.finalsItem.count({
      where: { reportId: existing.id, removedInAmendment: null, finalizedAt: null },
    });


    await tx.finalsAmendment.create({
      data: {
        reportId: existing.id,
        amendmentNumber: nextAmendmentNum,
        fromManifestRevision: existing.manifestRevision,
        toManifestRevision: latestManifest.revision,
        addedCount: diff.toAdd.length,
        removedCount: diff.toRemove.length,
        movedLaneCount: diff.movedLaneCount,
        summaryJson: {
          addedLpns: diff.toAdd.map((a) => ({ lpn: a.lpn, lane: a.lane, routeCode: a.routeCode })),
          removedLpns: diff.toRemove.map((r) => ({ lpn: r.lpn, lane: r.lane, routeCode: r.routeCode })),
          movedLpns: diff.toUpdate
            .filter((u) => u.laneChanged)
            .map((u) => ({ lpn: u.existing.lpn, fromLane: u.existing.lane, toLane: u.next.lane })),
        } as Prisma.InputJsonValue,
        createdByUserId: options.userId,
      },
    });

    await tx.finalsReport.update({
      where: { id: existing.id },
      data: {
        manifestSnapshotId: latestManifest.id,
        manifestRevision: latestManifest.revision,
        inventorySyncId: latestSync?.id ?? existing.inventorySyncId,
        laneSource,
        skippedServiceCount: built.skippedServiceCount,
        skippedNoLpnCount: built.skippedNoLpnCount,
        amendmentCount: nextAmendmentNum,
        amendedAt: now,
        generationSources: locked.generationSources ? {
          ...locked.generationSources as Prisma.JsonObject, laneByRoute: Object.fromEntries(laneByRoute),
        } : undefined,
      },
    });
    const checks = await readManifestChecks(tx, existing.id);
    const complete = activeTotal + checks.length > 0 && !activeRemaining && checks.every(i => i.finalizedAt);
    await tx.finalsReport.update({ where: { id: existing.id },
      data: { completedAt: complete ? locked.completedAt ?? now : null } });
  });

  const report = await getFinalsReportDetail(existing.id);
  return {
    changed: true as const,
    amendment: {
      amendmentNumber: nextAmendmentNum,
      fromManifestRevision: existing.manifestRevision,
      toManifestRevision: latestManifest.revision,
      addedCount: diff.toAdd.length,
      removedCount: diff.toRemove.length,
      movedLaneCount: diff.movedLaneCount,
    },
    report,
  };
}

export async function scanFinalsReport(options: {
  id: string;
  scannedValue: string;
  lane?: string;
  itemId?: string;
  source?: "scanner" | "manual" | "camera";
  userId: string;
}) {
  const scannedValue = options.scannedValue.trim();
  if (!scannedValue) throw new FinalsError("Scan a barcode value first.", 400);
  const currentLane = options.lane?.trim() || null;
  const finalizeMethod: FinalsMethod = options.source === "manual" ? "manual_ui" : options.source === "camera" ? "camera" : "scan";
  const logMethod = options.source === "manual" ? "manual_entry" : finalizeMethod;

  return prisma.$transaction(async (tx) => {
    await lockFinal(tx, options.id);
    const report = await tx.finalsReport.findUnique({
      where: { id: options.id },
      select: { id: true, archivedAt: true, completedAt: true },
    });
    if (!report) throw new FinalsError("Finals report not found.", 404);
    if (report.archivedAt) throw new FinalsError("Archived Finals reports cannot be scanned.", 400);

    const rows = await tx.finalsItem.findMany({
      where: { reportId: options.id, removedInAmendment: null },
      include: { finalizedByUser: { select: { displayName: true } } },
    });

    const selected = options.itemId ? rows.filter(row => row.id === options.itemId) : rows;
    if ((options.itemId || options.source === "camera") &&
        !selected.some(row => row.lpn.trim().toUpperCase() === scannedValue.toUpperCase())) {
      throw new FinalsError("This unit changed. Reload the lane and try again.", 409);
    }
    const match = matchFinalsScan({
      items: selected,
      scannedValue,
      currentLane,
    });

    const now = new Date();
    let message = "";
    let updatedItemId: string | null = match.item?.id ?? null;

    if (match.outcome === "matched") {
      await tx.finalsItem.update({
        where: { id: match.item.id },
        data: {
          finalizedAt: now,
          finalizedMethod: finalizeMethod,
          finalizedByUserId: options.userId,
          manualNote: options.source === "manual" ? "Manual barcode entry" : null,
        },
      });
      message =
        finalizeMethod === "manual_ui"
          ? `Finalized ${match.item.lpn} in ${match.item.lane} (manual entry).`
          : `Finalized ${match.item.lpn} in ${match.item.lane}.`;
    } else if (match.outcome === "already_finalized") {
      const how = match.item.finalizedMethod === "manual_ui" ? "Manual (UI)" : match.item.finalizedMethod === "camera" ? "Camera OCR" : "Scanned";
      message = `${match.item.lpn} was already finalized (${how}).`;
    } else if (match.outcome === "wrong_lane") {
      message = `WRONG LANE — ${match.item.lpn} belongs in ${match.item.lane} (${match.item.routeCode}), not ${currentLane}.`;
    } else {
      updatedItemId = null;
      message = `No matching label in this Final (${scannedValue}). Check unresolved manifest lines.`;
    }

    await tx.finalsScanLog.create({
      data: {
        reportId: options.id,
        itemId: updatedItemId,
        lane: currentLane,
        scannedValue,
        method: logMethod,
        outcome: match.outcome,
        message,
        userId: options.userId,
      },
    });

    const refreshedRows = await tx.finalsItem.findMany({
      where: { reportId: options.id },
      include: { finalizedByUser: { select: { displayName: true } } },
    });
    const mappedItems = sortItems([...refreshedRows.map(mapItem), ...await readManifestChecks(tx, options.id)]);
    const summary = summarizeFinalsItems(mappedItems);

    let completedAt = report.completedAt;
    if (summary.completed && !completedAt) {
      completedAt = now;
      await tx.finalsReport.update({ where: { id: options.id }, data: { completedAt: now } });
    } else if (!summary.completed && completedAt) {
      completedAt = null;
      await tx.finalsReport.update({ where: { id: options.id }, data: { completedAt: null } });
    }

    const matchedMappedItem = match.item ? mappedItems.find((i) => i.id === match.item.id) ?? null : null;
    const laneSummary = currentLane
      ? summary.lanes.find((l) => l.lane.toUpperCase() === currentLane.toUpperCase()) ?? null
      : null;

    return {
      outcome: match.outcome,
      message,
      item: matchedMappedItem,
      laneSummary,
      summary,
      completedAt: completedAt?.toISOString() ?? null,
    };
  });
}

export async function toggleFinalsItemManual(options: {
  id: string;
  itemId: string;
  finalized: boolean;
  manualNote?: string;
  userId: string;
}) {
  return prisma.$transaction(async (tx) => {
    await lockFinal(tx, options.id);
    const report = await tx.finalsReport.findUnique({
      where: { id: options.id },
      select: { id: true, archivedAt: true, completedAt: true },
    });
    if (!report) throw new FinalsError("Finals report not found.", 404);
    if (report.archivedAt) throw new FinalsError("Archived Finals reports cannot be modified.", 400);

    const item = await tx.finalsItem.findFirst({
      where: { id: options.itemId, reportId: options.id },
    });
    if (!item) throw new FinalsError("Finals item not found.", 404);
    if (item.removedInAmendment !== null) {
      throw new FinalsError("This item was removed by an amendment and cannot be modified.", 400);
    }

    const now = new Date();
    const cleanedNote = options.manualNote?.trim() || null;

    await tx.finalsItem.update({
      where: { id: item.id },
      data: options.finalized
        ? {
            finalizedAt: now,
            finalizedMethod: "manual_ui",
            finalizedByUserId: options.userId,
            manualNote: cleanedNote,
          }
        : {
            finalizedAt: null,
            finalizedMethod: null,
            finalizedByUserId: null,
            manualNote: null,
          },
    });

    await tx.finalsScanLog.create({
      data: {
        reportId: options.id,
        itemId: item.id,
        lane: item.lane,
        scannedValue: item.lpn,
        method: options.finalized ? "manual_ui" : "unfinalize",
        outcome: "matched",
        message: options.finalized
          ? `Marked finalized via UI${cleanedNote ? ` (${cleanedNote})` : ""}.`
          : "Unmarked finalized via UI.",
        userId: options.userId,
      },
    });

    const refreshedRows = await tx.finalsItem.findMany({
      where: { reportId: options.id },
      include: { finalizedByUser: { select: { displayName: true } } },
    });
    const mappedItems = sortItems([...refreshedRows.map(mapItem), ...await readManifestChecks(tx, options.id)]);
    const summary = summarizeFinalsItems(mappedItems);

    let completedAt = report.completedAt;
    if (summary.completed && !completedAt) {
      completedAt = now;
      await tx.finalsReport.update({ where: { id: options.id }, data: { completedAt: now } });
    } else if (!summary.completed && completedAt) {
      completedAt = null;
      await tx.finalsReport.update({ where: { id: options.id }, data: { completedAt: null } });
    }

    const updatedItem = mappedItems.find((i) => i.id === item.id) ?? null;
    const laneSummary = summary.lanes.find((l) => l.lane === item.lane) ?? null;

    return {
      item: updatedItem,
      laneSummary,
      summary,
      completedAt: completedAt?.toISOString() ?? null,
    };
  });
}

export async function updateFinalsReport(options: {
  id: string;
  archived?: boolean;
  title?: string;
}) {
  const existing = await prisma.finalsReport.findUnique({ where: { id: options.id }, select: { id: true } });
  if (!existing) throw new FinalsError("Finals report not found.", 404);

  await prisma.finalsReport.update({
    where: { id: options.id },
    data: {
      ...(options.archived !== undefined ? { archivedAt: options.archived ? new Date() : null } : {}),
      ...(options.title !== undefined ? { title: options.title.trim() } : {}),
    },
  });

  return getFinalsReportDetail(options.id);
}

export async function deleteFinalsReport(id: string) {
  const existing = await prisma.finalsReport.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw new FinalsError("Finals report not found.", 404);
  await prisma.finalsReport.delete({ where: { id } });
  return { deleted: true };
}
