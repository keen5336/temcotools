import { prisma } from "@/lib/db/warehouse";
import type { RelayOwner } from "@/lib/api-relay/control";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { normalizeManifestDate } from "@/lib/manifests-core";
import { listPickWaveLocations } from "@/lib/pick-wave-locations";
import { PickWaveValidationError } from "@/lib/pick-wave-validation";
import { createPickWaveFromItems } from "@/lib/pick-waves";
import { buildWmsRouteMappings, formatWmsDispatchDate, parseWmsRoutesPayload } from "@/lib/pick-waves-wms";
import {
  isSameWarehouseDay,
  matchManifestItemsToInventory,
  warehouseCalendarDay,
} from "@/lib/pick-waves-manifest-core";

export type PickWaveManifestReadiness = {
  dispatchDate: string;
  todayWarehouseDate: string;
  canCreate: boolean;
  warnings: string[];
  manifest: {
    id: string;
    manifestDate: string;
    revision: number;
    routeCount: number;
    stopCount: number;
    physicalCount: number;
    serviceCount: number;
    createdAt: string;
    loadedAt: string;
    createdBy: string | null;
    isFreshToday: boolean;
  } | null;
  inventory: {
    id: string;
    filename: string;
    uniqueLpns: number;
    insertedCount: number;
    updatedCount: number;
    createdAt: string;
    syncedBy: string | null;
    isFreshToday: boolean;
  } | null;
  existingWave: {
    id: string;
    name: string;
    createdAt: string;
    archivedAt: string | null;
  } | null;
};

export async function getPickWaveManifestReadiness(rawDispatchDate: string): Promise<PickWaveManifestReadiness> {
  const dispatchDate = normalizeManifestDate(rawDispatchDate);
  const now = new Date();
  const todayWarehouseDate = warehouseCalendarDay(now);

  const [latestManifest, latestSync] = await Promise.all([
    prisma.routeManifestSnapshot.findFirst({
      where: { manifestDate: dispatchDate },
      orderBy: { revision: "desc" },
      include: { createdByUser: { select: { displayName: true } } },
    }),
    prisma.wmsInventorySync.findFirst({
      orderBy: { createdAt: "desc" },
      include: { syncedByUser: { select: { displayName: true } } },
    }),
  ]);

  const existingWaveRow =
    latestManifest && latestSync
      ? await prisma.pickWave.findFirst({
          where: {
            manifestSnapshotId: latestManifest.id,
            inventorySyncId: latestSync.id,
          },
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, createdAt: true, archivedAt: true },
        })
      : null;

  const loadedAt = latestManifest?.lastLoadedAt ?? latestManifest?.createdAt;
  const manifestFresh = loadedAt ? isSameWarehouseDay(loadedAt, now) : false;
  const inventoryFresh = latestSync ? isSameWarehouseDay(latestSync.createdAt, now) : false;

  const warnings: string[] = [];
  if (!latestManifest) {
    warnings.push(
      `No Route Manifest has been loaded for ${dispatchDate}. Load it from Route Planner via Connect Temco → Load Manifest first.`,
    );
  } else if (!manifestFresh) {
    const loadedDay = warehouseCalendarDay(loadedAt);
    warnings.push(
      `The latest manifest for ${dispatchDate} (Rev #${latestManifest.revision}) was loaded on ${loadedDay}, not today (${todayWarehouseDate}). Reload the manifest from Route Planner before building a pick wave.`,
    );
  }

  if (!latestSync) {
    warnings.push("WMS Inventory has not been synced yet. Click Update Inventory before building a pick wave.");
  } else if (!inventoryFresh) {
    const syncedDay = warehouseCalendarDay(latestSync.createdAt);
    warnings.push(
      `WMS Inventory was last updated on ${syncedDay}, not today (${todayWarehouseDate}). Click Update Inventory before building a pick wave.`,
    );
  }

  if (existingWaveRow && latestManifest && latestSync) {
    warnings.push(
      `Pick wave "${existingWaveRow.name}" was already created from Manifest Rev #${latestManifest.revision} and the latest Inventory update. Load a newer manifest or update inventory before creating another pick wave.`,
    );
  }

  return {
    dispatchDate,
    todayWarehouseDate,
    canCreate: Boolean(manifestFresh && inventoryFresh && !existingWaveRow),
    warnings,
    manifest: latestManifest
      ? {
          id: latestManifest.id,
          manifestDate: latestManifest.manifestDate,
          revision: latestManifest.revision,
          routeCount: latestManifest.routeCount,
          stopCount: latestManifest.stopCount,
          physicalCount: latestManifest.physicalCount,
          serviceCount: latestManifest.serviceCount,
          createdAt: latestManifest.createdAt.toISOString(),
          loadedAt: (loadedAt ?? latestManifest.createdAt).toISOString(),
          createdBy: latestManifest.createdByUser?.displayName ?? null,
          isFreshToday: manifestFresh,
        }
      : null,
    inventory: latestSync
      ? {
          id: latestSync.id,
          filename: latestSync.filename,
          uniqueLpns: latestSync.uniqueLpns,
          insertedCount: latestSync.insertedCount,
          updatedCount: latestSync.updatedCount,
          createdAt: latestSync.createdAt.toISOString(),
          syncedBy: latestSync.syncedByUser?.displayName ?? null,
          isFreshToday: inventoryFresh,
        }
      : null,
    existingWave: existingWaveRow
      ? {
          id: existingWaveRow.id,
          name: existingWaveRow.name,
          createdAt: existingWaveRow.createdAt.toISOString(),
          archivedAt: existingWaveRow.archivedAt?.toISOString() ?? null,
        }
      : null,
  };
}

async function tryFetchWmsLoadLocations(owner: RelayOwner | undefined, dispatchDate: string, connectionId?: string) {
  if (!owner) return new Map<string, string | null>();
  try {
    const status = await getRelayStatus(owner);
    const wmsConnections = status.connections.filter((c) => c.relayId === "wms" && c.ready);
    const selected = connectionId ? wmsConnections.find((c) => c.id === connectionId) : wmsConnections[0];
    if (!selected) return new Map<string, string | null>();
    const wmsDate = formatWmsDispatchDate(dispatchDate);
    const res = (await requestViaRelay(owner, selected.id, "get_delivery_routes", { dispatchDate: wmsDate })) as {
      ok?: boolean;
      status?: number;
      body?: string;
    };
    if (!res?.ok || !res.body || (res.status && (res.status < 200 || res.status >= 300))) {
      return new Map<string, string | null>();
    }
    const { loadLocationByRoute } = parseWmsRoutesPayload(res.body);
    return loadLocationByRoute;
  } catch {
    return new Map<string, string | null>();
  }
}

export async function createPickWaveFromManifest(options: {
  name: string;
  dispatchDate: string;
  userId: string;
  owner?: RelayOwner;
  connectionId?: string;
  manifestSnapshotId?: string;
  inventorySyncId?: string;
}) {
  const name = options.name.trim();
  if (!name) throw new PickWaveValidationError("A pick-wave name is required.");

  const readiness = await getPickWaveManifestReadiness(options.dispatchDate);
  if (!readiness.canCreate || !readiness.manifest || !readiness.inventory) {
    throw new PickWaveValidationError(
      readiness.warnings[0] || "Manifest and WMS Inventory must both be updated today before creating a pick wave.",
    );
  }

  if ((options.manifestSnapshotId && options.manifestSnapshotId !== readiness.manifest.id) ||
      (options.inventorySyncId && options.inventorySyncId !== readiness.inventory.id)) {
    throw new PickWaveValidationError("The manifest or inventory changed. Check the latest sources before creating this wave.");
  }

  const manifestItems = await prisma.routeManifestItem.findMany({
    where: { snapshotId: readiness.manifest.id, isServiceOrAccessory: false },
    orderBy: { rowIndex: "asc" },
  });

  if (!manifestItems.length) {
    throw new PickWaveValidationError(`Manifest Rev #${readiness.manifest.revision} for ${readiness.dispatchDate} has no physical items.`);
  }

  const orderNumbers = [...new Set(manifestItems.map((i) => i.customerOrderNumber).filter(Boolean))];
  const inventoryRows = orderNumbers.length
    ? await prisma.wmsInventoryItem.findMany({
        where: { OR: [{ asnOnly: false }, { asnOpen: true }], orderNumber: { in: orderNumbers, mode: "insensitive" } },
      })
    : [];

  const matched = matchManifestItemsToInventory(manifestItems, inventoryRows);
  if (!matched.items.length) {
    throw new PickWaveValidationError("No pick-wave items could be generated from this manifest.");
  }

  const configuredLocations = await listPickWaveLocations();
  const loadLocationByRoute = await tryFetchWmsLoadLocations(options.owner, readiness.dispatchDate, options.connectionId);
  const { routeMappings, unmappedLocations } = buildWmsRouteMappings(
    matched.items,
    loadLocationByRoute,
    configuredLocations,
  );

  const pickWave = await createPickWaveFromItems({
    name,
    sourceFilename: `Manifest ${readiness.dispatchDate} Rev #${readiness.manifest.revision}`,
    items: matched.items,
    routeMappings,
    userId: options.userId,
    dispatchDate: readiness.dispatchDate,
    manifestSnapshotId: readiness.manifest.id,
    inventorySyncId: readiness.inventory.id,
  });

  return {
    pickWave,
    manifest: readiness.manifest,
    inventory: readiness.inventory,
    matching: {
      physicalManifestLines: matched.physicalManifestLines,
      matchedLines: matched.matchedLines,
      unmatchedLines: matched.unmatchedLines,
      matchedLpnCount: matched.matchedLpnCount,
      unmatchedSamples: matched.unmatchedSamples,
    },
    routesWithoutLanes: routeMappings.filter(m => !m.stagingLocation).map(m => m.routeNumber),
    autoMappedStagingCount: routeMappings.filter((m) => Boolean(m.stagingLocation)).length,
    unmappedLocations,
  };
}
