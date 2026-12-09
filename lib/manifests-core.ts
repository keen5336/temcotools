import { createHash } from "node:crypto";
import { z } from "zod";

export class ManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestValidationError";
  }
}

export const manifestItemInputSchema = z.object({
  qty: z.coerce.number().int().min(1).max(9999).default(1),
  sku: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  lpn: z.string().trim().max(120).nullable().optional(),
});

export const manifestStopInputSchema = z.object({
  stopNumber: z.coerce.number().int().min(0).max(9999),
  stopType: z.string().trim().min(1).max(64),
  serviceType: z.string().trim().max(120).default(""),
  orderKey: z.string().trim().max(120).nullable().optional(),
  customerOrderNumber: z.string().trim().max(120).default(""),
  dwoNumber: z.string().trim().max(120).nullable().optional(),
  msnNumber: z.string().trim().max(120).nullable().optional(),
  clientName: z.string().trim().max(240).default(""),
  address: z.string().trim().max(400).default(""),
  eta: z.string().trim().max(64).nullable().optional(),
  etd: z.string().trim().max(64).nullable().optional(),
  items: z.array(manifestItemInputSchema).max(500).default([]),
});

export const manifestRouteInputSchema = z.object({
  routeCode: z.string().trim().max(64).default(""),
  routeId: z.string().trim().max(64).nullable().optional(),
  resourceKey: z.string().trim().max(200).nullable().optional(),
  driverName: z.string().trim().max(200).nullable().optional(),
  carrier: z.string().trim().max(120).nullable().optional(),
  totalDistance: z.string().trim().max(64).nullable().optional(),
  totalElapsedTime: z.string().trim().max(64).nullable().optional(),
  leaveTime: z.string().trim().max(64).nullable().optional(),
  returnTime: z.string().trim().max(64).nullable().optional(),
  stops: z.array(manifestStopInputSchema).max(1000).default([]),
});

export const manifestPayloadSchema = z.object({
  manifestDate: z.string().trim().min(8).max(40),
  sourceLabel: z.string().trim().min(1).max(100).default("Route Planner"),
  routes: z.array(manifestRouteInputSchema).min(1).max(500),
});

export type ManifestPayloadInput = z.infer<typeof manifestPayloadSchema>;

export type ManifestRouteSummary = {
  routeCode: string;
  routeId: string | null;
  resourceKey: string | null;
  driverName: string | null;
  carrier: string | null;
  totalDistance: string | null;
  totalElapsedTime: string | null;
  leaveTime: string | null;
  returnTime: string | null;
  stopCount: number;
  itemCount: number;
  physicalCount: number;
  serviceCount: number;
};

export type NormalizedManifestItem = {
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
};

export type NormalizedManifest = {
  manifestDate: string;
  sourceLabel: string;
  contentHash: string;
  routeCount: number;
  stopCount: number;
  itemCount: number;
  physicalCount: number;
  serviceCount: number;
  routes: ManifestRouteSummary[];
  items: NormalizedManifestItem[];
};

export type ManifestDiffItem = {
  itemKey: string;
  routeCode: string;
  stopNumber: number;
  serviceType: string;
  customerOrderNumber: string;
  dwoNumber: string | null;
  clientName: string;
  address: string;
  sku: string;
  description: string;
  qty: number;
  isServiceOrAccessory: boolean;
  lpn: string | null;
};

export type ManifestDiffMovedItem = ManifestDiffItem & {
  previousRouteCode: string;
  previousStopNumber: number;
  previousQty: number;
};

export type ManifestDiffChangedItem = ManifestDiffItem & {
  previousQty: number;
  previousStopNumber: number;
  previousDescription: string;
  changes: string[];
};

export type ManifestRouteDriverChange = {
  routeCode: string;
  previousDriverName: string | null;
  driverName: string | null;
};

export type ManifestDiffResult = {
  added: ManifestDiffItem[];
  removed: ManifestDiffItem[];
  moved: ManifestDiffMovedItem[];
  changed: ManifestDiffChangedItem[];
  driverChanges: ManifestRouteDriverChange[];
  summary: {
    added: number;
    removed: number;
    moved: number;
    changed: number;
    physicalAdded: number;
    physicalRemoved: number;
    physicalMoved: number;
    physicalChanged: number;
  };
};

const SERVICE_DESC_PATTERN = /^(?:M9[0-9A-Z]{2}\b|Revisit\s*-)/i;

export function isServiceOrAccessoryItem(sku: string, description: string): boolean {
  const cleanSku = sku.trim();
  const cleanDesc = description.trim();
  if (cleanSku === "863701") return true;
  if (SERVICE_DESC_PATTERN.test(cleanDesc)) return true;
  return false;
}

export function normalizeManifestDate(raw: string): string {
  const trimmed = String(raw || "").trim();
  const iso = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\b|$)/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const mdy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\b|$)/);
  if (mdy) {
    const month = Number(mdy[1]);
    const day = Number(mdy[2]);
    const year = Number(mdy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  throw new ManifestValidationError(`Invalid manifest date "${raw}". Expected YYYY-MM-DD or MM/DD/YYYY.`);
}

export function extractRouteCode(driverName: string | null | undefined, resourceKey: string | null | undefined, routeId: string | null | undefined): string {
  const driver = String(driverName || "").trim();
  const match = driver.match(/(SH\d+)\s*$/i) || driver.match(/\b(SH\d+)\b/i);
  if (match) return match[1].toUpperCase();
  const rk = String(resourceKey || "").trim();
  const rkMatch = rk.match(/3PLShakopee_(\d+)/i);
  if (rkMatch) return `TRUCK-${rkMatch[1]}`;
  if (rk) return rk.slice(0, 64);
  if (routeId) return String(routeId).trim().slice(0, 64);
  return "UNASSIGNED";
}

function cleanText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function cleanOptional(value: string | null | undefined): string | null {
  const cleaned = cleanText(value);
  return cleaned ? cleaned : null;
}

const SKIP_STOP_TYPES = new Set(["initial", "final", "complexpickup"]);

export function normalizeManifestPayload(input: unknown): NormalizedManifest {
  const parsed = manifestPayloadSchema.safeParse(input);
  if (!parsed.success) {
    throw new ManifestValidationError(parsed.error.issues[0]?.message || "Invalid manifest payload.");
  }
  const data = parsed.data;
  const manifestDate = normalizeManifestDate(data.manifestDate);
  const sourceLabel = cleanText(data.sourceLabel) || "Route Planner";

  const routes: ManifestRouteSummary[] = [];
  const rawItems: Omit<NormalizedManifestItem, "rowIndex" | "itemKey">[] = [];
  let totalStops = 0;

  for (const route of data.routes) {
    const driverName = cleanOptional(route.driverName);
    const resourceKey = cleanOptional(route.resourceKey);
    const routeId = cleanOptional(route.routeId);
    const routeCode = cleanText(route.routeCode) || extractRouteCode(driverName, resourceKey, routeId);

    const deliveryStops = route.stops.filter((stop) => {
      const st = cleanText(stop.stopType).toLowerCase();
      return !SKIP_STOP_TYPES.has(st);
    });

    if (deliveryStops.length === 0) continue;

    let routeItemCount = 0;
    let routePhysicalCount = 0;
    let routeServiceCount = 0;

    for (const stop of deliveryStops) {
      totalStops += 1;
      const stopType = cleanText(stop.stopType);
      const serviceType = cleanText(stop.serviceType);
      const orderKey = cleanOptional(stop.orderKey);
      const customerOrderNumber = cleanText(stop.customerOrderNumber);
      const dwoNumber = cleanOptional(stop.dwoNumber);
      const msnNumber = cleanOptional(stop.msnNumber);
      const clientName = cleanText(stop.clientName);
      const address = cleanText(stop.address);
      const eta = cleanOptional(stop.eta);
      const etd = cleanOptional(stop.etd);

      for (const item of stop.items) {
        const sku = cleanText(item.sku);
        if (!sku) continue;
        const description = cleanText(item.description);
        const qty = item.qty;
        const isServiceOrAccessory = isServiceOrAccessoryItem(sku, description);
        const lpn = cleanOptional(item.lpn);

        routeItemCount += 1;
        if (isServiceOrAccessory) routeServiceCount += 1;
        else routePhysicalCount += 1;

        rawItems.push({
          routeCode,
          routeId,
          resourceKey,
          driverName,
          stopNumber: stop.stopNumber,
          stopType,
          serviceType,
          orderKey,
          customerOrderNumber,
          dwoNumber,
          msnNumber,
          clientName,
          address,
          eta,
          etd,
          sku,
          description,
          qty,
          isServiceOrAccessory,
          lpn,
        });
      }
    }

    routes.push({
      routeCode,
      routeId,
      resourceKey,
      driverName,
      carrier: cleanOptional(route.carrier),
      totalDistance: cleanOptional(route.totalDistance),
      totalElapsedTime: cleanOptional(route.totalElapsedTime),
      leaveTime: cleanOptional(route.leaveTime),
      returnTime: cleanOptional(route.returnTime),
      stopCount: deliveryStops.length,
      itemCount: routeItemCount,
      physicalCount: routePhysicalCount,
      serviceCount: routeServiceCount,
    });
  }

  if (routes.length === 0 || rawItems.length === 0) {
    throw new ManifestValidationError("No active delivery routes or items were found in this manifest.");
  }

  // Assign stable occurrence-indexed itemKeys deterministically regardless of route order
  // so moved stops keep the exact same itemKey across snapshots.
  const keyedOrder = rawItems
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ka = `${a.item.customerOrderNumber.toUpperCase()}|${(a.item.dwoNumber || "").toUpperCase()}|${a.item.sku.toUpperCase()}|${a.item.description}|${a.item.qty}`;
      const kb = `${b.item.customerOrderNumber.toUpperCase()}|${(b.item.dwoNumber || "").toUpperCase()}|${b.item.sku.toUpperCase()}|${b.item.description}|${b.item.qty}`;
      return ka.localeCompare(kb) || a.item.routeCode.localeCompare(b.item.routeCode) || a.item.stopNumber - b.item.stopNumber || a.idx - b.idx;
    });

  const occCounts = new Map<string, number>();
  const assignedKeys = new Array<string>(rawItems.length);
  for (const { item, idx } of keyedOrder) {
    const baseKey = `${item.customerOrderNumber.toUpperCase()}|${(item.dwoNumber || "").toUpperCase()}|${item.sku.toUpperCase()}`;
    const nextOcc = (occCounts.get(baseKey) || 0) + 1;
    occCounts.set(baseKey, nextOcc);
    assignedKeys[idx] = `${baseKey}#${nextOcc}`;
  }

  const items: NormalizedManifestItem[] = rawItems.map((item, idx) => ({
    ...item,
    rowIndex: idx + 1,
    itemKey: assignedKeys[idx],
  }));

  const canonicalForHash = {
    manifestDate,
    routes: [...routes]
      .sort((a, b) => a.routeCode.localeCompare(b.routeCode))
      .map((r) => [r.routeCode, r.driverName || "", r.stopCount, r.itemCount]),
    items: [...items]
      .sort((a, b) => a.itemKey.localeCompare(b.itemKey))
      .map((i) => [
        i.itemKey,
        i.routeCode,
        i.stopNumber,
        i.stopType,
        i.serviceType,
        i.customerOrderNumber,
        i.dwoNumber || "",
        i.clientName,
        i.sku,
        i.qty,
        i.description,
      ]),
  };

  const contentHash = createHash("sha256").update(JSON.stringify(canonicalForHash)).digest("hex");
  const physicalCount = items.filter((i) => !i.isServiceOrAccessory).length;
  const serviceCount = items.length - physicalCount;

  routes.sort((a, b) => a.routeCode.localeCompare(b.routeCode, undefined, { numeric: true }));

  return {
    manifestDate,
    sourceLabel,
    contentHash,
    routeCount: routes.length,
    stopCount: totalStops,
    itemCount: items.length,
    physicalCount,
    serviceCount,
    routes,
    items,
  };
}

export type DiffableItem = Pick<
  NormalizedManifestItem,
  | "itemKey"
  | "routeCode"
  | "stopNumber"
  | "serviceType"
  | "customerOrderNumber"
  | "dwoNumber"
  | "clientName"
  | "address"
  | "sku"
  | "description"
  | "qty"
  | "isServiceOrAccessory"
  | "lpn"
>;

export type DiffableRoute = Pick<ManifestRouteSummary, "routeCode" | "driverName">;

function toDiffItem(item: DiffableItem): ManifestDiffItem {
  return {
    itemKey: item.itemKey,
    routeCode: item.routeCode,
    stopNumber: item.stopNumber,
    serviceType: item.serviceType,
    customerOrderNumber: item.customerOrderNumber,
    dwoNumber: item.dwoNumber,
    clientName: item.clientName,
    address: item.address,
    sku: item.sku,
    description: item.description,
    qty: item.qty,
    isServiceOrAccessory: item.isServiceOrAccessory,
    lpn: item.lpn,
  };
}

export function diffManifestSnapshots(
  previousItems: readonly DiffableItem[],
  currentItems: readonly DiffableItem[],
  previousRoutes: readonly DiffableRoute[] = [],
  currentRoutes: readonly DiffableRoute[] = [],
): ManifestDiffResult {
  const prevByKey = new Map<string, DiffableItem>();
  for (const item of previousItems) prevByKey.set(item.itemKey, item);

  const currByKey = new Map<string, DiffableItem>();
  for (const item of currentItems) currByKey.set(item.itemKey, item);

  const added: ManifestDiffItem[] = [];
  const removed: ManifestDiffItem[] = [];
  const moved: ManifestDiffMovedItem[] = [];
  const changed: ManifestDiffChangedItem[] = [];

  for (const curr of currentItems) {
    const prev = prevByKey.get(curr.itemKey);
    if (!prev) {
      added.push(toDiffItem(curr));
      continue;
    }
    if (prev.routeCode !== curr.routeCode) {
      moved.push({
        ...toDiffItem(curr),
        previousRouteCode: prev.routeCode,
        previousStopNumber: prev.stopNumber,
        previousQty: prev.qty,
      });
      continue;
    }
    const changes: string[] = [];
    if (prev.qty !== curr.qty) changes.push(`Qty ${prev.qty} → ${curr.qty}`);
    if (prev.stopNumber !== curr.stopNumber) changes.push(`Stop #${prev.stopNumber} → #${curr.stopNumber}`);
    if (prev.description !== curr.description) changes.push("Description updated");
    if (changes.length > 0) {
      changed.push({
        ...toDiffItem(curr),
        previousQty: prev.qty,
        previousStopNumber: prev.stopNumber,
        previousDescription: prev.description,
        changes,
      });
    }
  }

  for (const prev of previousItems) {
    if (!currByKey.has(prev.itemKey)) {
      removed.push(toDiffItem(prev));
    }
  }

  const prevDrivers = new Map<string, string | null>();
  for (const r of previousRoutes) prevDrivers.set(r.routeCode, r.driverName ?? null);
  const driverChanges: ManifestRouteDriverChange[] = [];
  for (const r of currentRoutes) {
    if (prevDrivers.has(r.routeCode)) {
      const prevName = prevDrivers.get(r.routeCode) ?? null;
      const currName = r.driverName ?? null;
      if (prevName !== currName) {
        driverChanges.push({ routeCode: r.routeCode, previousDriverName: prevName, driverName: currName });
      }
    }
  }

  const sortByRouteStop = <T extends { routeCode: string; stopNumber: number; customerOrderNumber: string; sku: string }>(arr: T[]) =>
    arr.sort(
      (a, b) =>
        a.routeCode.localeCompare(b.routeCode, undefined, { numeric: true }) ||
        a.stopNumber - b.stopNumber ||
        a.customerOrderNumber.localeCompare(b.customerOrderNumber) ||
        a.sku.localeCompare(b.sku),
    );

  sortByRouteStop(added);
  sortByRouteStop(removed);
  sortByRouteStop(moved);
  sortByRouteStop(changed);

  return {
    added,
    removed,
    moved,
    changed,
    driverChanges,
    summary: {
      added: added.length,
      removed: removed.length,
      moved: moved.length,
      changed: changed.length,
      physicalAdded: added.filter((i) => !i.isServiceOrAccessory).length,
      physicalRemoved: removed.filter((i) => !i.isServiceOrAccessory).length,
      physicalMoved: moved.filter((i) => !i.isServiceOrAccessory).length,
      physicalChanged: changed.filter((i) => !i.isServiceOrAccessory).length,
    },
  };
}
