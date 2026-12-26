import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/warehouse";
import {
  diffManifestSnapshots,
  ManifestValidationError,
  normalizeManifestDate,
  normalizeManifestPayload,
  type ManifestDiffResult,
  type ManifestRouteSummary,
} from "@/lib/manifests-core";

export { ManifestValidationError, diffManifestSnapshots, normalizeManifestDate, normalizeManifestPayload };
export type { ManifestDiffResult, ManifestRouteSummary };

export type ManifestDateGroup = {
  manifestDate: string;
  revisionCount: number;
  latestSnapshotId: string;
  latestRevision: number;
  latestLoadedAt: string;
  latestCreatedAt: string;
  latestCreatedBy: string | null;
  routeCount: number;
  stopCount: number;
  itemCount: number;
  physicalCount: number;
  serviceCount: number;
  addedCount: number;
  removedCount: number;
  movedCount: number;
  changedCount: number;
};

export type ManifestSnapshotSummary = {
  id: string;
  manifestDate: string;
  revision: number;
  contentHash: string;
  sourceLabel: string;
  routeCount: number;
  stopCount: number;
  itemCount: number;
  physicalCount: number;
  serviceCount: number;
  addedCount: number;
  removedCount: number;
  movedCount: number;
  changedCount: number;
  loadedAt: string;
  createdAt: string;
  createdBy: string | null;
};

export type ManifestSnapshotDetail = ManifestSnapshotSummary & {
  routes: ManifestRouteSummary[];
  items: {
    id: string;
    rowIndex: number;
    routeCode: string;
    routeId: string | null;
    resourceKey: string | null;
    driverName: string | null;
    stopNumber: number;
    stopType: string;
    serviceType: string;
    orderKey: string | null;
    customerOrderNumber: string;
    dwoNumber: string | null;
    msnNumber: string | null;
    clientName: string;
    address: string;
    eta: string | null;
    etd: string | null;
    sku: string;
    description: string;
    qty: number;
    isServiceOrAccessory: boolean;
    itemKey: string;
    lpn: string | null;
  }[];
};

function parseRoutesJson(raw: unknown): ManifestRouteSummary[] {
  return Array.isArray(raw) ? (raw as ManifestRouteSummary[]) : [];
}

function toSummary(row: {
  id: string;
  manifestDate: string;
  revision: number;
  contentHash: string;
  sourceLabel: string;
  routeCount: number;
  stopCount: number;
  itemCount: number;
  physicalCount: number;
  serviceCount: number;
  addedCount: number;
  removedCount: number;
  movedCount: number;
  changedCount: number;
  lastLoadedAt: Date | null;
  createdAt: Date;
  createdByUser: { displayName: string } | null;
}): ManifestSnapshotSummary {
  return {
    id: row.id,
    manifestDate: row.manifestDate,
    revision: row.revision,
    contentHash: row.contentHash,
    sourceLabel: row.sourceLabel,
    routeCount: row.routeCount,
    stopCount: row.stopCount,
    itemCount: row.itemCount,
    physicalCount: row.physicalCount,
    serviceCount: row.serviceCount,
    addedCount: row.addedCount,
    removedCount: row.removedCount,
    movedCount: row.movedCount,
    changedCount: row.changedCount,
    loadedAt: (row.lastLoadedAt ?? row.createdAt).toISOString(),
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdByUser?.displayName ?? null,
  };
}

export async function listManifestDates(): Promise<ManifestDateGroup[]> {
  const snapshots = await prisma.routeManifestSnapshot.findMany({
    orderBy: [{ manifestDate: "desc" }, { revision: "desc" }],
    include: { createdByUser: { select: { displayName: true } } },
  });

  const groups = new Map<string, ManifestDateGroup>();
  for (const snap of snapshots) {
    const existing = groups.get(snap.manifestDate);
    if (!existing) {
      groups.set(snap.manifestDate, {
        manifestDate: snap.manifestDate,
        revisionCount: 1,
        latestSnapshotId: snap.id,
        latestRevision: snap.revision,
        latestLoadedAt: (snap.lastLoadedAt ?? snap.createdAt).toISOString(),
        latestCreatedAt: snap.createdAt.toISOString(),
        latestCreatedBy: snap.createdByUser?.displayName ?? null,
        routeCount: snap.routeCount,
        stopCount: snap.stopCount,
        itemCount: snap.itemCount,
        physicalCount: snap.physicalCount,
        serviceCount: snap.serviceCount,
        addedCount: snap.addedCount,
        removedCount: snap.removedCount,
        movedCount: snap.movedCount,
        changedCount: snap.changedCount,
      });
    } else {
      existing.revisionCount += 1;
    }
  }
  return [...groups.values()];
}

export async function listSnapshotsForDate(rawDate: string): Promise<ManifestSnapshotSummary[]> {
  const manifestDate = normalizeManifestDate(rawDate);
  const rows = await prisma.routeManifestSnapshot.findMany({
    where: { manifestDate },
    orderBy: { revision: "desc" },
    include: { createdByUser: { select: { displayName: true } } },
  });
  return rows.map(toSummary);
}

export async function getManifestSnapshot(id: string): Promise<ManifestSnapshotDetail | null> {
  const row = await prisma.routeManifestSnapshot.findUnique({
    where: { id },
    include: {
      createdByUser: { select: { displayName: true } },
      items: { orderBy: { rowIndex: "asc" } },
    },
  });
  if (!row) return null;
  return {
    ...toSummary(row),
    routes: parseRoutesJson(row.routesJson),
    items: row.items.map((item) => ({
      id: item.id,
      rowIndex: item.rowIndex,
      routeCode: item.routeCode,
      routeId: item.routeId,
      resourceKey: item.resourceKey,
      driverName: item.driverName,
      stopNumber: item.stopNumber,
      stopType: item.stopType,
      serviceType: item.serviceType,
      orderKey: item.orderKey,
      customerOrderNumber: item.customerOrderNumber,
      dwoNumber: item.dwoNumber,
      msnNumber: item.msnNumber,
      clientName: item.clientName,
      address: item.address,
      eta: item.eta,
      etd: item.etd,
      sku: item.sku,
      description: item.description,
      qty: item.qty,
      isServiceOrAccessory: item.isServiceOrAccessory,
      itemKey: item.itemKey,
      lpn: item.lpn,
    })),
  };
}

export async function diffSavedSnapshots(fromId: string, toId: string) {
  const [fromSnap, toSnap] = await Promise.all([getManifestSnapshot(fromId), getManifestSnapshot(toId)]);
  if (!fromSnap || !toSnap) return null;
  const diff = diffManifestSnapshots(fromSnap.items, toSnap.items, fromSnap.routes, toSnap.routes);
  return {
    from: {
      id: fromSnap.id,
      manifestDate: fromSnap.manifestDate,
      revision: fromSnap.revision,
      createdAt: fromSnap.createdAt,
      createdBy: fromSnap.createdBy,
    },
    to: {
      id: toSnap.id,
      manifestDate: toSnap.manifestDate,
      revision: toSnap.revision,
      createdAt: toSnap.createdAt,
      createdBy: toSnap.createdBy,
    },
    diff,
  };
}

export async function saveManifestSnapshot(input: unknown, createdByUserId?: string) {
  const normalized = normalizeManifestPayload(input);

  return prisma.$transaction(async (tx) => {
    const latest = await tx.routeManifestSnapshot.findFirst({
      where: { manifestDate: normalized.manifestDate },
      orderBy: { revision: "desc" },
      include: {
        createdByUser: { select: { displayName: true } },
        items: true,
      },
    });

    // Existing content hashes omit dispatch metadata. Compare it separately
    // so a reprint with distances is captured without revising identical reports.
    const prior = new Map(parseRoutesJson(latest?.routesJson ?? []).map(r => [r.routeCode, r]));
    if (latest && latest.contentHash === normalized.contentHash && normalized.routes.every(r => {
      const old = prior.get(r.routeCode);
      return old && old.routeId === r.routeId && old.totalDistance === r.totalDistance;
    })) {
      // Confirming the same report today must not change its revision or break existing references.
      const updated = await tx.routeManifestSnapshot.update({
        where: { id: latest.id },
        data: { lastLoadedAt: new Date() },
        select: { lastLoadedAt: true },
      });
      return {
        unchanged: true,
        snapshot: toSummary({ ...latest, ...updated }),
        diffSummary: {
          added: 0,
          removed: 0,
          moved: 0,
          changed: 0,
          physicalAdded: 0,
          physicalRemoved: 0,
          physicalMoved: 0,
          physicalChanged: 0,
        },
      };
    }

    const diff = latest
      ? diffManifestSnapshots(latest.items, normalized.items, parseRoutesJson(latest.routesJson), normalized.routes)
      : null;

    const nextRevision = latest ? latest.revision + 1 : 1;

    const created = await tx.routeManifestSnapshot.create({
      data: {
        manifestDate: normalized.manifestDate,
        revision: nextRevision,
        contentHash: normalized.contentHash,
        sourceLabel: normalized.sourceLabel,
        routeCount: normalized.routeCount,
        stopCount: normalized.stopCount,
        itemCount: normalized.itemCount,
        physicalCount: normalized.physicalCount,
        serviceCount: normalized.serviceCount,
        addedCount: diff ? diff.summary.added : 0,
        removedCount: diff ? diff.summary.removed : 0,
        movedCount: diff ? diff.summary.moved : 0,
        changedCount: diff ? diff.summary.changed : 0,
        routesJson: normalized.routes as unknown as Prisma.InputJsonValue,
        createdByUserId: createdByUserId ?? null,
        items: {
          createMany: {
            data: normalized.items.map((item) => ({
              rowIndex: item.rowIndex,
              routeCode: item.routeCode,
              routeId: item.routeId,
              resourceKey: item.resourceKey,
              driverName: item.driverName,
              stopNumber: item.stopNumber,
              stopType: item.stopType,
              serviceType: item.serviceType,
              orderKey: item.orderKey,
              customerOrderNumber: item.customerOrderNumber,
              dwoNumber: item.dwoNumber,
              msnNumber: item.msnNumber,
              clientName: item.clientName,
              address: item.address,
              eta: item.eta,
              etd: item.etd,
              sku: item.sku,
              description: item.description,
              qty: item.qty,
              isServiceOrAccessory: item.isServiceOrAccessory,
              itemKey: item.itemKey,
              lpn: item.lpn,
            })),
          },
        },
      },
      include: { createdByUser: { select: { displayName: true } } },
    });

    return {
      unchanged: false,
      snapshot: toSummary(created),
      diffSummary: diff
        ? diff.summary
        : {
            added: 0,
            removed: 0,
            moved: 0,
            changed: 0,
            physicalAdded: 0,
            physicalRemoved: 0,
            physicalMoved: 0,
            physicalChanged: 0,
          },
    };
  });
}

export async function deleteManifestSnapshot(id: string): Promise<boolean> {
  const existing = await prisma.routeManifestSnapshot.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return false;
  await prisma.routeManifestSnapshot.delete({ where: { id } });
  return true;
}
