import { z } from "zod";
import type { ManifestRouteSummary } from "@/lib/manifests-core";

export class StagingLaneValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StagingLaneValidationError";
  }
}

export type FillStrategy = "letter_first" | "door_first";
export type DoorDirection = "asc" | "desc";

const zonesSchema = z.record(z.string().regex(/^([1-9]|1[0-6])$/), z.enum(["employee", "ic", "shared"]));
export type DoorZones = z.infer<typeof zonesSchema>;
export type DoorZone = DoorZones[string];

export type StagingLaneConfigState = {
  doorZones?: DoorZones;
  fillStrategy: FillStrategy;
  doorDirection: DoorDirection;
  clearInactiveRoutes: boolean;
};

export type StagingLaneRuleState = {
  lane: string;
  door: number;
  letter: string;
  blocked: boolean;
  lockedRoute: string | null;
};

export type WmsWarehouseRoute = {
  uid: string;
  routeNumber: string;
  stagingLocation: string;
  deluxingLocation: string;
  preDeluxeLocation: string;
  loadingDockUid: string;
  driverName: string;
  monday: string;
  tuesday: string;
  wednesday: string;
  thursday: string;
  friday: string;
  saturday: string;
  sunday: string;
};

export type StagingAssignmentRow = {
  routeCode: string;
  driverName: string | null;
  distanceKm: number | null;
  onManifest: boolean;
  locked: boolean;
  currentLane: string | null;
  targetLane: string | null;
  wmsUid: string | null;
  status: "unchanged" | "assign" | "move" | "clear" | "overflow" | "missing_in_wms";
};

export type WmsRouteEditOp = {
  phase: "clear_inactive" | "clear_collision" | "assign";
  uid: string;
  routeNumber: string;
  fromLane: string;
  stagingLocation: string;
  deluxingLocation: string;
  preDeluxeLocation: string;
  loadingDockUid: string;
  driverName: string;
  monday: string;
  tuesday: string;
  wednesday: string;
  thursday: string;
  friday: string;
  saturday: string;
  sunday: string;
};

export type StagingPlanResult = {
  doorZones: DoorZones;
  openLaneOrder: string[];
  assignments: StagingAssignmentRow[];
  wmsOperations: WmsRouteEditOp[];
  warnings: string[];
  summary: {
    activeManifestRoutes: number;
    lockedCount: number;
    dynamicAssignedCount: number;
    clearedCount: number;
    changedCount: number;
    unchangedCount: number;
    overflowCount: number;
  };
};

export const stagingConfigUpdateSchema = z.object({
  config: z.object({
    fillStrategy: z.enum(["letter_first", "door_first"]),
    doorDirection: z.enum(["asc", "desc"]),
    doorZones: zonesSchema.optional(),
    clearInactiveRoutes: z.boolean(),
  }).strict(),
  lanes: z.array(
    z.object({
      lane: z.string().trim().min(1).max(32),
      blocked: z.boolean(),
      lockedRoute: z.string().trim().max(32).nullable(),
    }).strict(),
  ).max(500),
}).strict();

export function stagingConfig(row?: {
  fillStrategy: string; doorDirection: string; clearInactiveRoutes: boolean; doorZones: unknown;
} | null): StagingLaneConfigState {
  return {
    fillStrategy: row?.fillStrategy === "door_first" ? "door_first" : "letter_first",
    doorDirection: row?.doorDirection === "asc" ? "asc" : "desc",
    clearInactiveRoutes: row?.clearInactiveRoutes ?? true,
    doorZones: zonesSchema.parse(row?.doorZones ?? {}),
  };
}

export function parseLaneParts(lane: string): { door: number; letter: string } {
  const m = lane.trim().toUpperCase().match(/^(?:STG-)?(\d+)-([A-Z]+)$/);
  if (!m) return { door: 999, letter: lane.trim().toUpperCase() };
  return { door: Number(m[1]), letter: m[2] };
}

export function normalizeRouteCode(raw: string | null | undefined): string | null {
  const cleaned = String(raw || "").trim().toUpperCase();
  if (!cleaned) return null;
  return cleaned;
}

export function extractRouteNumber(routeCode: string): number | null {
  const m = routeCode.trim().toUpperCase().match(/^SH(\d+)$/);
  return m ? Number(m[1]) : null;
}

export function routeGroup(code: string): Exclude<DoorZone, "shared"> | null {
  const n = extractRouteNumber(code);
  if (n === null || n < 1) return null;
  return n <= 20 ? "employee" : "ic";
}

export function defaultLaneBlocked(lane: string): boolean {
  const { door, letter } = parseLaneParts(lane);
  // Default floor setup (fully editable in Staging Lanes UI):
  // Doors 4-7 start blocked until IC routes (>20) are locked onto specific lanes;
  // Door 8, 13, 14 are blocked; 11-A and 12-A are blocked; rest of 9-12 open.
  if (door >= 4 && door <= 8) return true;
  if (door === 13 || door === 14) return true;
  if ((door === 11 || door === 12) && letter === "A") return true;
  return false;
}

export function sortOpenLanes(
  rules: readonly StagingLaneRuleState[],
  config: Pick<StagingLaneConfigState, "fillStrategy" | "doorDirection">,
): StagingLaneRuleState[] {
  const open = rules.filter((r) => !r.blocked && !r.lockedRoute);
  return [...open].sort((a, b) => {
    const doorCmp = config.doorDirection === "desc" ? b.door - a.door : a.door - b.door;
    const letterCmp = a.letter.localeCompare(b.letter);
    if (config.fillStrategy === "door_first") {
      return doorCmp || letterCmp || a.lane.localeCompare(b.lane);
    }
    // letter_first: all A's closest to doors first, then B's, C's, D's, E's
    return letterCmp || doorCmp || a.lane.localeCompare(b.lane);
  });
}

// Use dedicated doors first so a longer route cannot take the only shared
// space available to another group. Each pool retains the configured order.
export function lanePools(ordered: readonly StagingLaneRuleState[], zones: DoorZones = {}) {
  const pools: Record<DoorZone, StagingLaneRuleState[]> = { employee: [], ic: [], shared: [] };
  for (const lane of ordered) pools[zones[lane.door] ?? "shared"].push(lane);
  return pools;
}

function readField(row: Record<string, unknown>, candidates: readonly string[]): string {
  const map = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row)) map.set(k.toLowerCase(), v);
  for (const name of candidates) {
    const val = map.get(name.toLowerCase());
    if (val !== undefined && val !== null) {
      if (typeof val === "boolean") return val ? "true" : "";
      const s = String(val).trim();
      if (s !== "null" && s !== "undefined") return s;
    }
  }
  return "";
}

function readWmsLane(row: Record<string, unknown>) {
  // Warehouse Routes space-pads each segment separately, e.g. "STG  -9    -B    ".
  // Only strip separator padding on staging codes. Other location names can contain spaces.
  return readField(row, ["StagingLocation", "LoadLocation"]).toUpperCase()
    .replace(/^STG\s*-\s*(\d+)\s*-\s*([A-Z]+)$/, "STG-$1-$2");
}

export function parseWmsWarehouseRoutesPayload(body: string): WmsWarehouseRoute[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new StagingLaneValidationError("WMS GetWarehouseRoutes returned invalid JSON.");
  }

  let rows: unknown[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (obj.Success === false) {
      throw new StagingLaneValidationError(String(obj.Message || "WMS GetWarehouseRoutes failed."));
    }
    if (Array.isArray(obj.Data)) rows = obj.Data;
    else if (Array.isArray(obj.data)) rows = obj.data;
    else if (Array.isArray(obj.Routes)) rows = obj.Routes;
  }

  const out: WmsWarehouseRoute[] = [];
  for (const entry of rows) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const routeNumber = readField(rec, ["RouteNumber", "Route", "route_number"]).toUpperCase();
    const uid = readField(rec, ["UID", "Uid", "Id", "WarehouseRouteUid", "PO_WarehouseRoute_UID"]);
    if (!routeNumber || !uid) continue;
    out.push({
      uid: String(Math.trunc(Number(uid)) || uid),
      routeNumber,
      stagingLocation: readWmsLane(rec),
      deluxingLocation: readField(rec, ["DeluxingLocation"]),
      preDeluxeLocation: readField(rec, ["PreDeluxeLocation"]),
      loadingDockUid: readField(rec, ["PO_LoadingDock_UID", "LoadingDockUid"]) || "0",
      driverName: readField(rec, ["DriverName", "Driver"]),
      monday: readField(rec, ["Monday"]),
      tuesday: readField(rec, ["Tuesday"]),
      wednesday: readField(rec, ["Wednesday"]),
      thursday: readField(rec, ["Thursday"]),
      friday: readField(rec, ["Friday"]),
      saturday: readField(rec, ["Saturday"]),
      sunday: readField(rec, ["Sunday"]),
    });
  }
  return out;
}

function parseDistance(raw: string | null | undefined): number {
  const n = Number(String(raw ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function computeStagingPlan(options: {
  rules: readonly StagingLaneRuleState[];
  config: StagingLaneConfigState;
  manifestRoutes: readonly Pick<ManifestRouteSummary, "routeCode" | "driverName" | "totalDistance">[];
  wmsRoutes?: readonly WmsWarehouseRoute[];
}): StagingPlanResult {
  const { rules, config, manifestRoutes, wmsRoutes = [] } = options;
  const wmsByRoute = new Map<string, WmsWarehouseRoute>();
  for (const r of wmsRoutes) {
    wmsByRoute.set(r.routeNumber.toUpperCase(), r);
  }
  const hasWmsContext = wmsRoutes.length > 0;

  const manifestByRoute = new Map<string, { driverName: string | null; distanceKm: number }>();
  for (const m of manifestRoutes) {
    const code = m.routeCode.trim().toUpperCase();
    if (!code) continue;
    manifestByRoute.set(code, {
      driverName: m.driverName ?? null,
      distanceKm: parseDistance(m.totalDistance),
    });
  }

  const lockedLaneByRoute = new Map<string, string>();
  for (const r of rules) {
    if (r.lockedRoute) {
      lockedLaneByRoute.set(r.lockedRoute.trim().toUpperCase(), r.lane);
    }
  }

  const openLanes = sortOpenLanes(rules, config);
  const openLaneOrder = openLanes.map((l) => l.lane);

  const targetLaneByRoute = new Map<string, string | null>();
  const assignments: StagingAssignmentRow[] = [];
  const warnings: string[] = [];

  // 1. Locked routes always hold their configured locked lane
  for (const [routeCode, lane] of [...lockedLaneByRoute.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  )) {
    targetLaneByRoute.set(routeCode, lane);
    const m = manifestByRoute.get(routeCode);
    const wms = wmsByRoute.get(routeCode);
    const currentLane = wms?.stagingLocation || null;
    const status: StagingAssignmentRow["status"] =
      hasWmsContext && !wms
        ? "missing_in_wms"
        : !hasWmsContext || currentLane === lane
          ? "unchanged"
          : currentLane
            ? "move"
            : "assign";
    if (status === "missing_in_wms") {
      warnings.push(`Locked route ${routeCode} (${lane}) was not found in WMS Warehouse Routes.`);
    }
    assignments.push({
      routeCode,
      driverName: m?.driverName ?? wms?.driverName ?? null,
      distanceKm: m ? m.distanceKm : null,
      onManifest: Boolean(m),
      locked: true,
      currentLane,
      targetLane: lane,
      wmsUid: wms?.uid ?? null,
      status,
    });
  }

  // 2. Dynamic manifest routes (not locked): sort by furthest distance first
  const dynamicManifestRoutes = [...manifestByRoute.entries()]
    .filter(([code]) => !lockedLaneByRoute.has(code))
    .sort((a, b) => b[1].distanceKm - a[1].distanceKm || a[0].localeCompare(b[0], undefined, { numeric: true }));

  const pools = lanePools(openLanes, config.doorZones);
  let overflowCount = 0;
  let dynamicAssignedCount = 0;

  for (const [routeCode, info] of dynamicManifestRoutes) {
    const wms = wmsByRoute.get(routeCode);
    const currentLane = wms?.stagingLocation || null;
    const group = routeGroup(routeCode);
    const dedicated = group ? pools[group].shift() : undefined;
    const assignedLane = (dedicated ?? pools.shared.shift())?.lane;
    if (!assignedLane) {
      overflowCount++;
      const pool = group === "ic" ? "IC or shared" : group === "employee" ? "employee or shared" : "shared";
      warnings.push(`${routeCode} has no open ${pool} lane. Adjust door zones, open a lane or set a route lock.`);
      assignments.push({
        routeCode,
        driverName: info.driverName,
        distanceKm: info.distanceKm,
        onManifest: true,
        locked: false,
        currentLane,
        targetLane: null,
        wmsUid: wms?.uid ?? null,
        status: "overflow",
      });
      continue;
    }

    dynamicAssignedCount++;
    targetLaneByRoute.set(routeCode, assignedLane);
    const status: StagingAssignmentRow["status"] =
      hasWmsContext && !wms
        ? "missing_in_wms"
        : !hasWmsContext
          ? "assign"
          : currentLane === assignedLane
            ? "unchanged"
            : currentLane
              ? "move"
              : "assign";
    if (status === "missing_in_wms") {
      warnings.push(`Active manifest route ${routeCode} was not found in WMS Warehouse Routes.`);
    }
    assignments.push({
      routeCode,
      driverName: info.driverName,
      distanceKm: info.distanceKm,
      onManifest: true,
      locked: false,
      currentLane,
      targetLane: assignedLane,
      wmsUid: wms?.uid ?? null,
      status,
    });
  }

  // 3. Inactive unlocked WMS routes currently holding a staging lane -> clear to ""
  let clearedCount = 0;
  if (config.clearInactiveRoutes && hasWmsContext) {
    const inactiveWithLane = wmsRoutes
      .filter((r) => {
        const code = r.routeNumber.toUpperCase();
        return !lockedLaneByRoute.has(code) && !manifestByRoute.has(code) && Boolean(r.stagingLocation);
      })
      .sort((a, b) => a.routeNumber.localeCompare(b.routeNumber, undefined, { numeric: true }));

    for (const wms of inactiveWithLane) {
      clearedCount++;
      targetLaneByRoute.set(wms.routeNumber.toUpperCase(), "");
      assignments.push({
        routeCode: wms.routeNumber.toUpperCase(),
        driverName: wms.driverName || null,
        distanceKm: null,
        onManifest: false,
        locked: false,
        currentLane: wms.stagingLocation,
        targetLane: null,
        wmsUid: wms.uid,
        status: "clear",
      });
    }
  }

  if (hasWmsContext && !config.clearInactiveRoutes) {
    // Keep occupied lanes visible even when inactive routes are left alone.
    const targets = new Set(targetLaneByRoute.values());
    for (const r of wmsRoutes) {
      if (!r.stagingLocation || manifestByRoute.has(r.routeNumber) || lockedLaneByRoute.has(r.routeNumber)) continue;
      if (targets.has(r.stagingLocation)) warnings.push(`${r.routeNumber} still holds ${r.stagingLocation}. Move it or enable inactive route clearing.`);
      assignments.push({
        routeCode: r.routeNumber, driverName: r.driverName || null, distanceKm: null, onManifest: false,
        locked: false, currentLane: r.stagingLocation, targetLane: r.stagingLocation, wmsUid: r.uid, status: "unchanged",
      });
    }
  }

  // 4. Build collision-safe WMS edit operations (clear inactive -> clear swap collisions -> assign targets)
  const wmsOperations: WmsRouteEditOp[] = [];
  if (hasWmsContext) {
    const makeOp = (wms: WmsWarehouseRoute, phase: WmsRouteEditOp["phase"], stagingLocation: string): WmsRouteEditOp => ({
      phase,
      uid: wms.uid,
      routeNumber: wms.routeNumber,
      fromLane: wms.stagingLocation,
      stagingLocation,
      deluxingLocation: wms.deluxingLocation,
      preDeluxeLocation: wms.preDeluxeLocation,
      loadingDockUid: wms.loadingDockUid || "0",
      driverName: wms.driverName,
      monday: wms.monday,
      tuesday: wms.tuesday,
      wednesday: wms.wednesday,
      thursday: wms.thursday,
      friday: wms.friday,
      saturday: wms.saturday,
      sunday: wms.sunday,
    });

    const clearedSet = new Set<string>();
    const changingAssigns: { wms: WmsWarehouseRoute; target: string }[] = [];

    for (const [routeCode, target] of targetLaneByRoute.entries()) {
      const wms = wmsByRoute.get(routeCode);
      if (!wms) continue;
      const desired = target ?? "";
      if (wms.stagingLocation === desired) continue;
      if (desired === "") {
        wmsOperations.push(makeOp(wms, "clear_inactive", ""));
        clearedSet.add(routeCode);
      } else {
        changingAssigns.push({ wms, target: desired });
      }
    }

    // Any lane desired by a changing route that is currently held by another changing route
    // gets vacated first so WMS never hits a temporary duplicate-location conflict.
    const desiredTargets = new Set(changingAssigns.map((c) => c.target));
    for (const item of changingAssigns) {
      if (item.wms.stagingLocation && desiredTargets.has(item.wms.stagingLocation) && !clearedSet.has(item.wms.routeNumber)) {
        wmsOperations.push(makeOp(item.wms, "clear_collision", ""));
        clearedSet.add(item.wms.routeNumber);
      }
    }

    for (const item of changingAssigns) {
      wmsOperations.push(makeOp(item.wms, "assign", item.target));
    }
  }

  const changedCount = assignments.filter((a) => a.status === "assign" || a.status === "move" || a.status === "clear").length;
  const unchangedCount = assignments.filter((a) => a.status === "unchanged").length;

  return {
    doorZones: config.doorZones ?? {},
    openLaneOrder,
    assignments,
    wmsOperations,
    warnings,
    summary: {
      activeManifestRoutes: manifestByRoute.size,
      lockedCount: lockedLaneByRoute.size,
      dynamicAssignedCount,
      clearedCount,
      changedCount,
      unchangedCount,
      overflowCount,
    },
  };
}
