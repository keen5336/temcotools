import { z } from "zod";
import { parseLaneParts } from "@/lib/staging-lanes-core";
import type { WmsInventoryRecord } from "@/lib/wms-inventory-core";

export const UNASSIGNED_LANE = "UNASSIGNED";

export const finalsCreateSchema = z
  .object({
    dispatchDate: z.string().min(8).max(20),
    title: z.string().trim().max(120).optional(),
    connectionId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const finalsPatchSchema = z
  .object({
    archived: z.boolean().optional(),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const finalsScanSchema = z
  .object({
    scannedValue: z.string().trim().min(1).max(500),
    lane: z.string().trim().max(80).optional(),
    source: z.enum(["scanner", "manual"]).optional(),
  })
  .strict();

export const finalsItemToggleSchema = z
  .object({
    finalized: z.boolean(),
    manualNote: z.string().trim().max(300).optional(),
  })
  .strict();

export const finalsAmendSchema = z
  .object({
    connectionId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export type FinalsManifestSourceItem = {
  routeCode: string;
  driverName: string | null;
  stopNumber: number;
  customerOrderNumber: string;
  dwoNumber: string | null;
  clientName: string;
  sku: string;
  description: string;
  qty: number;
  isServiceOrAccessory: boolean;
};

export type BuiltFinalsItem = {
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
};

export type BuiltFinalsResult = {
  items: BuiltFinalsItem[];
  skippedServiceCount: number;
  skippedNoLpnCount: number;
  unmatchedSamples: {
    routeCode: string;
    orderNumber: string;
    sku: string;
    description: string;
  }[];
};

export type FinalsMethod = "scan" | "manual_ui";

export type FinalsItemLike = {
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
  finalizedAt: string | null;
  finalizedMethod: FinalsMethod | null;
  finalizedBy: string | null;
  manualNote: string | null;
  addedInAmendment: number;
  removedInAmendment: number | null;
};

export type FinalsLaneSummary = {
  lane: string;
  routes: string[];
  drivers: string[];
  totalItems: number;
  finalizedCount: number;
  scannedCount: number;
  manualUiCount: number;
  remainingCount: number;
  percentComplete: number;
  completed: boolean;
  lastFinalizedAt: string | null;
};

export type FinalsOverallSummary = {
  totalItems: number;
  finalizedCount: number;
  scannedCount: number;
  manualUiCount: number;
  remainingCount: number;
  removedCount: number;
  percentComplete: number;
  completed: boolean;
  laneCount: number;
  completedLaneCount: number;
  lanes: FinalsLaneSummary[];
};

export function compareLanes(a: string, b: string): number {
  const aUn = a.toUpperCase() === UNASSIGNED_LANE;
  const bUn = b.toUpperCase() === UNASSIGNED_LANE;
  if (aUn && bUn) return 0;
  if (aUn) return 1;
  if (bUn) return -1;
  const pa = parseLaneParts(a);
  const pb = parseLaneParts(b);
  if (pa && pb) {
    if (pa.door !== pb.door) return pa.door - pb.door;
    if (pa.letter !== pb.letter) return pa.letter.localeCompare(pb.letter);
  }
  return a.localeCompare(b, undefined, { numeric: true });
}

function statusPriority(status: string): number {
  const s = status.trim().toLowerCase();
  if (s === "delivered") return 2;
  if (s === "p retrning" || s === "returning") return 1;
  return 0;
}

function compareInventoryCandidates(a: WmsInventoryRecord, b: WmsInventoryRecord): number {
  const p = statusPriority(a.status) - statusPriority(b.status);
  if (p !== 0) return p;
  if (a.receivedDate !== b.receivedDate) return b.receivedDate.localeCompare(a.receivedDate);
  return a.lpn.localeCompare(b.lpn);
}

function cleanOptional(value: string | null | undefined): string | null {
  const v = String(value ?? "").trim();
  return v ? v : null;
}

export function buildFinalsItemsFromManifest(options: {
  manifestItems: readonly FinalsManifestSourceItem[];
  inventoryRows: readonly WmsInventoryRecord[];
  laneByRoute: ReadonlyMap<string, string | null>;
}): BuiltFinalsResult {
  const { manifestItems, inventoryRows, laneByRoute } = options;

  const byOrder = new Map<string, WmsInventoryRecord[]>();
  for (const row of inventoryRows) {
    const key = row.orderNumber.trim().toUpperCase();
    if (!key) continue;
    const list = byOrder.get(key);
    if (list) list.push(row);
    else byOrder.set(key, [row]);
  }
  for (const list of byOrder.values()) {
    list.sort(compareInventoryCandidates);
  }

  let skippedServiceCount = 0;
  let skippedNoLpnCount = 0;
  const usedLpns = new Set<string>();
  const items: BuiltFinalsItem[] = [];
  const unmatchedSamples: BuiltFinalsResult["unmatchedSamples"] = [];

  for (const m of manifestItems) {
    if (m.isServiceOrAccessory) {
      skippedServiceCount++;
      continue;
    }

    const orderKey = m.customerOrderNumber.trim().toUpperCase();
    const candidates = (byOrder.get(orderKey) || []).filter((r) => !usedLpns.has(r.lpn.toUpperCase()));
    const skuUp = m.sku.trim().toUpperCase();
    const descUp = m.description.trim().toUpperCase();
    const firstToken = descUp.split(/\s+/)[0] || "";

    // Pass 1: exact SKU match (STH orders)
    let matches = candidates.filter((r) => r.sku.trim().toUpperCase() === skuUp);
    // Pass 2: model number at start of manifest description (THD / Home Delivery)
    if (matches.length === 0 && firstToken) {
      matches = candidates.filter((r) => r.sku.trim().toUpperCase() === firstToken);
    }
    // Pass 3: inventory SKU appears in manifest description
    if (matches.length === 0 && descUp) {
      matches = candidates.filter((r) => {
        const invSku = r.sku.trim().toUpperCase();
        return invSku.length >= 4 && descUp.includes(invSku);
      });
    }

    const qty = Math.max(1, m.qty || 1);
    const activeMatches = matches.filter((r) => statusPriority(r.status) === 0);
    const pool = activeMatches.length > 0 ? activeMatches : matches;
    const chosen = pool.slice(0, qty);

    if (chosen.length === 0) {
      skippedNoLpnCount++;
      if (unmatchedSamples.length < 30) {
        unmatchedSamples.push({
          routeCode: m.routeCode,
          orderNumber: m.customerOrderNumber,
          sku: m.sku,
          description: m.description,
        });
      }
      continue;
    }

    const routeUp = m.routeCode.trim().toUpperCase();
    const lane = cleanOptional(laneByRoute.get(routeUp)) || UNASSIGNED_LANE;

    for (const inv of chosen) {
      const lpn = inv.lpn.trim();
      if (!lpn) {
        skippedNoLpnCount++;
        continue;
      }
      usedLpns.add(lpn.toUpperCase());
      items.push({
        lane,
        routeCode: routeUp,
        driverName: cleanOptional(m.driverName),
        stopNumber: m.stopNumber,
        customerOrderNumber: m.customerOrderNumber.trim(),
        dwoNumber: cleanOptional(m.dwoNumber),
        clientName: m.clientName.trim(),
        lpn,
        sku: cleanOptional(inv.sku) ?? m.sku.trim(),
        description: cleanOptional(inv.description) ?? m.description.trim(),
        trackingNumber: cleanOptional(inv.trackingNumber) ?? cleanOptional(m.dwoNumber),
        vendor: cleanOptional(inv.vendor),
        inventoryStatus: cleanOptional(inv.status),
      });
    }
  }

  items.sort(
    (a, b) =>
      compareLanes(a.lane, b.lane) ||
      a.stopNumber - b.stopNumber ||
      a.customerOrderNumber.localeCompare(b.customerOrderNumber) ||
      a.lpn.localeCompare(b.lpn),
  );

  return {
    items,
    skippedServiceCount,
    skippedNoLpnCount,
    unmatchedSamples,
  };
}

export function computePercent(finalized: number, total: number): number {
  if (total <= 0) return 0;
  if (finalized >= total) return 100;
  return Math.round((finalized / total) * 100);
}

export function summarizeFinalsItems(items: readonly FinalsItemLike[]): FinalsOverallSummary {
  const active = items.filter((item) => item.removedInAmendment === null);
  const removedCount = items.length - active.length;

  let finalizedCount = 0;
  let scannedCount = 0;
  let manualUiCount = 0;

  const byLane = new Map<
    string,
    {
      routes: Set<string>;
      drivers: Set<string>;
      totalItems: number;
      finalizedCount: number;
      scannedCount: number;
      manualUiCount: number;
      lastFinalizedAt: string | null;
    }
  >();

  for (const item of active) {
    let bucket = byLane.get(item.lane);
    if (!bucket) {
      bucket = {
        routes: new Set(),
        drivers: new Set(),
        totalItems: 0,
        finalizedCount: 0,
        scannedCount: 0,
        manualUiCount: 0,
        lastFinalizedAt: null,
      };
      byLane.set(item.lane, bucket);
    }
    bucket.routes.add(item.routeCode);
    if (item.driverName) bucket.drivers.add(item.driverName);
    bucket.totalItems++;

    if (item.finalizedAt) {
      finalizedCount++;
      bucket.finalizedCount++;
      if (item.finalizedMethod === "manual_ui") {
        manualUiCount++;
        bucket.manualUiCount++;
      } else {
        scannedCount++;
        bucket.scannedCount++;
      }
      if (!bucket.lastFinalizedAt || item.finalizedAt > bucket.lastFinalizedAt) {
        bucket.lastFinalizedAt = item.finalizedAt;
      }
    }
  }

  const lanes: FinalsLaneSummary[] = [...byLane.entries()]
    .sort((a, b) => compareLanes(a[0], b[0]))
    .map(([lane, b]) => {
      const remainingCount = b.totalItems - b.finalizedCount;
      const percentComplete = computePercent(b.finalizedCount, b.totalItems);
      return {
        lane,
        routes: [...b.routes].sort((a, c) => a.localeCompare(c, undefined, { numeric: true })),
        drivers: [...b.drivers],
        totalItems: b.totalItems,
        finalizedCount: b.finalizedCount,
        scannedCount: b.scannedCount,
        manualUiCount: b.manualUiCount,
        remainingCount,
        percentComplete,
        completed: b.totalItems > 0 && remainingCount === 0,
        lastFinalizedAt: b.lastFinalizedAt,
      };
    });

  const totalItems = active.length;
  const remainingCount = totalItems - finalizedCount;
  const completedLaneCount = lanes.filter((l) => l.completed).length;

  return {
    totalItems,
    finalizedCount,
    scannedCount,
    manualUiCount,
    remainingCount,
    removedCount,
    percentComplete: computePercent(finalizedCount, totalItems),
    completed: totalItems > 0 && remainingCount === 0,
    laneCount: lanes.length,
    completedLaneCount,
    lanes,
  };
}

export type FinalsScanMatchResult<T extends { id: string; lane: string; lpn: string; trackingNumber: string | null; customerOrderNumber: string; finalizedAt: Date | string | null; removedInAmendment: number | null }> =
  | { outcome: "matched"; item: T }
  | { outcome: "already_finalized"; item: T }
  | { outcome: "wrong_lane"; item: T }
  | { outcome: "not_in_final"; item: null };

export function matchFinalsScan<
  T extends {
    id: string;
    lane: string;
    routeCode: string;
    lpn: string;
    trackingNumber: string | null;
    customerOrderNumber: string;
    finalizedAt: Date | string | null;
    removedInAmendment: number | null;
  },
>(options: {
  items: readonly T[];
  scannedValue: string;
  currentLane?: string | null;
}): FinalsScanMatchResult<T> {
  const needle = options.scannedValue.trim().toUpperCase();
  if (!needle) return { outcome: "not_in_final", item: null };

  const active = options.items.filter((i) => i.removedInAmendment === null);
  const currentLaneUp = options.currentLane?.trim().toUpperCase() || null;

  // Match priority: exact LPN -> tracking number -> customer order number
  let candidates = active.filter((i) => i.lpn.trim().toUpperCase() === needle);
  if (candidates.length === 0) {
    candidates = active.filter((i) => (i.trackingNumber?.trim().toUpperCase() || "") === needle);
  }
  if (candidates.length === 0) {
    candidates = active.filter((i) => i.customerOrderNumber.trim().toUpperCase() === needle);
  }

  if (candidates.length === 0) {
    return { outcome: "not_in_final", item: null };
  }

  if (currentLaneUp) {
    const inLane = candidates.filter((i) => i.lane.trim().toUpperCase() === currentLaneUp);
    if (inLane.length > 0) {
      const unfinalized = inLane.find((i) => !i.finalizedAt);
      if (unfinalized) return { outcome: "matched", item: unfinalized };
      return { outcome: "already_finalized", item: inLane[0] };
    }
    const other = candidates.find((i) => !i.finalizedAt) ?? candidates[0];
    return { outcome: "wrong_lane", item: other };
  }

  const unfinalized = candidates.find((i) => !i.finalizedAt);
  if (unfinalized) return { outcome: "matched", item: unfinalized };
  return { outcome: "already_finalized", item: candidates[0] };
}

export function computeFinalsAmendmentDiff<
  TExisting extends {
    id: string;
    lpn: string;
    lane: string;
    routeCode: string;
    stopNumber: number;
    inventoryStatus: string | null;
    removedInAmendment: number | null;
  },
>(existingItems: readonly TExisting[], nextItems: readonly BuiltFinalsItem[]) {
  const activeExisting = existingItems.filter((i) => i.removedInAmendment === null);
  const existingByLpn = new Map<string, TExisting>();
  for (const item of activeExisting) {
    existingByLpn.set(item.lpn.trim().toUpperCase(), item);
  }

  const nextByLpn = new Map<string, BuiltFinalsItem>();
  for (const item of nextItems) {
    nextByLpn.set(item.lpn.trim().toUpperCase(), item);
  }

  const toAdd: BuiltFinalsItem[] = [];
  const toUpdate: { existing: TExisting; next: BuiltFinalsItem; laneChanged: boolean }[] = [];
  const toRemove: TExisting[] = [];

  for (const [lpnUp, next] of nextByLpn.entries()) {
    const existing = existingByLpn.get(lpnUp);
    if (!existing) {
      toAdd.push(next);
    } else {
      const laneChanged = existing.lane !== next.lane;
      if (
        laneChanged ||
        existing.routeCode !== next.routeCode ||
        existing.stopNumber !== next.stopNumber ||
        existing.inventoryStatus !== next.inventoryStatus
      ) {
        toUpdate.push({ existing, next, laneChanged });
      }
    }
  }

  for (const [lpnUp, existing] of existingByLpn.entries()) {
    if (!nextByLpn.has(lpnUp)) {
      toRemove.push(existing);
    }
  }

  return {
    toAdd,
    toRemove,
    toUpdate,
    movedLaneCount: toUpdate.filter((u) => u.laneChanged).length,
  };
}

function csvCell(value: string | number | null | undefined): string {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function finalsItemsToCsv(items: readonly FinalsItemLike[]): string {
  const header = [
    "Lane",
    "Route",
    "Stop",
    "LPN",
    "Order",
    "Client",
    "SKU",
    "Description",
    "Status",
    "Method",
    "Finalized At",
    "Finalized By",
    "Manual Note",
    "Amendment",
  ];
  const rows = [header.join(",")];
  for (const item of items) {
    const status =
      item.removedInAmendment !== null
        ? `Removed (Amend #${item.removedInAmendment})`
        : item.finalizedAt
          ? "Finalized"
          : "Remaining";
    const method =
      item.finalizedMethod === "manual_ui"
        ? "Manual (UI)"
        : item.finalizedMethod === "scan"
          ? "Scanned"
          : "";
    const amend =
      item.removedInAmendment !== null
        ? `Removed #${item.removedInAmendment}`
        : item.addedInAmendment > 0
          ? `Added #${item.addedInAmendment}`
          : "Original";
    rows.push(
      [
        item.lane,
        item.routeCode,
        item.stopNumber,
        item.lpn,
        item.customerOrderNumber,
        item.clientName,
        item.sku,
        item.description,
        status,
        method,
        item.finalizedAt ?? "",
        item.finalizedBy ?? "",
        item.manualNote ?? "",
        amend,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return rows.join("\r\n");
}
