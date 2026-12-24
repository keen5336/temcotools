import { z } from "zod";
import { parseLaneParts } from "@/lib/staging-lanes-core";
import type { WmsInventoryRecord } from "@/lib/wms-inventory-core";

export const UNASSIGNED_LANE = "UNASSIGNED";

export const finalsCreateSchema = z
  .object({
    dispatchDate: z.string().min(8).max(20),
    title: z.string().trim().max(120).optional(),
    reviewId: z.string().length(64).optional(),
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
    itemId: z.string().trim().min(1).max(128).optional(),
    source: z.enum(["scanner", "manual", "camera"]).optional(),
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

export type FinalsMethod = "scan" | "manual_ui" | "camera";

export type FinalsItemLike = {
  manifestCheck?: {
    manifestItemId: string; matched: number; qty: number; pallet: boolean;
    state: "open" | "found" | "missing" | "excluded"; by: string | null; at: string | null;
    version: string; evidence: string;
  };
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

function compareInventoryCandidates(a: WmsInventoryRecord, b: WmsInventoryRecord): number {
  if (a.receivedDate !== b.receivedDate) return b.receivedDate.localeCompare(a.receivedDate);
  return a.lpn.localeCompare(b.lpn);
}

function cleanOptional(value: string | null | undefined): string | null {
  const v = String(value ?? "").trim();
  return v ? v : null;
}

// Reserve exact order/SKU matches across the entire manifest before matching
// model numbers. An earlier description must never consume a later exact SKU.
export function matchFinalsLines<
  T extends { orderNumber: string; sku: string; lpn: string },
  Line extends Pick<FinalsManifestSourceItem, "customerOrderNumber" | "sku" | "description" | "qty" | "isServiceOrAccessory">,
>(
  lines: readonly Line[],
  candidates: readonly T[],
  eligible: (line: Line, row: T) => boolean,
) {
  const byOrder = new Map<string, T[]>();
  const used = new Set<string>();
  for (const row of candidates) {
    const order = row.orderNumber.trim().toUpperCase();
    if (!order || !row.lpn.trim() || !row.sku.trim()) continue;
    const bucket = byOrder.get(order) ?? [];
    bucket.push(row);
    byOrder.set(order, bucket);
  }
  const links = lines.map((): T[] => []);
  for (const pass of ["exact", "model", "description"]) {
    lines.forEach((line, index) => {
      if (line.isServiceOrAccessory || links[index].length >= Math.max(1, line.qty || 1)) return;
      if (pass === "description" && links[index].length) return;
      const order = line.customerOrderNumber.trim().toUpperCase();
      const description = line.description.trim().toUpperCase();
      const matches = (byOrder.get(order) ?? []).filter(row => {
        if (!eligible(line, row) || used.has(row.lpn.trim().toUpperCase())) return false;
        const sku = row.sku.trim().toUpperCase();
        if (pass === "exact") return sku === line.sku.trim().toUpperCase();
        if (pass === "model") return sku === description.split(/\s+/)[0];
        return sku.length >= 4 && description.includes(sku);
      });
      for (const row of matches) {
        const key = row.lpn.trim().toUpperCase();
        if (used.has(key)) continue;
        used.add(key);
        links[index].push(row);
        if (links[index].length >= Math.max(1, line.qty || 1)) break;
      }
    });
  }
  return links;
}

export function buildFinalsItemsFromManifest(options: {
  manifestItems: readonly FinalsManifestSourceItem[];
  inventoryRows: readonly WmsInventoryRecord[];
  laneByRoute: ReadonlyMap<string, string | null>;
}): BuiltFinalsResult {
  const { manifestItems, inventoryRows, laneByRoute } = options;

  // WMS status is informational. Match all physical lines in the manifest.
  const links = matchFinalsLines(manifestItems, [...inventoryRows].sort(compareInventoryCandidates), () => true);

  let skippedServiceCount = 0;
  let skippedNoLpnCount = 0;
  const items: BuiltFinalsItem[] = [];
  const unmatchedSamples: BuiltFinalsResult["unmatchedSamples"] = [];

  for (const [index, m] of manifestItems.entries()) {
    if (m.isServiceOrAccessory) {
      skippedServiceCount++;
      continue;
    }

    const chosen = links[index];
    if (chosen.length < m.qty) {
      skippedNoLpnCount++;
      if (unmatchedSamples.length < 30) {
        unmatchedSamples.push({
          routeCode: m.routeCode,
          orderNumber: m.customerOrderNumber,
          sku: m.sku,
          description: m.description,
        });
      }
    }

    const routeUp = m.routeCode.trim().toUpperCase();
    const lane = cleanOptional(laneByRoute.get(routeUp)) || UNASSIGNED_LANE;

    for (const inv of chosen) {
      const lpn = inv.lpn.trim();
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
  return Math.min(99, Math.round((finalized / total) * 100));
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

  const active = options.items.filter((i) => i.removedInAmendment === null && i.lpn.trim());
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
    customerOrderNumber?: string;
    sku?: string;
    driverName?: string | null;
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
        (existing.customerOrderNumber !== undefined && existing.customerOrderNumber !== next.customerOrderNumber) ||
        (existing.sku !== undefined && existing.sku !== next.sku) ||
        (existing.driverName !== undefined && existing.driverName !== next.driverName)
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
    "Amendment", "Manifest Qty", "Matched LPNs", "Last review", "Reviewer",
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
        : item.finalizedMethod === "camera" ? "Camera OCR" : item.finalizedMethod === "scan"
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
        item.manifestCheck ? "Manifest · " + item.manifestCheck.state : status,
        method,
        item.finalizedAt ?? "",
        item.finalizedBy ?? "",
        item.manualNote ?? "",
        amend, item.manifestCheck?.qty ?? '', item.manifestCheck?.matched ?? '', item.manifestCheck?.at ?? '', item.manifestCheck?.by ?? '',
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return rows.join("\r\n");
}
